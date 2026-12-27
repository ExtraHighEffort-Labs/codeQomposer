import { releaseCanvasMemory } from "../../browser/canvasMemory";

export function launchHighlights(detail: string) {
  const [copy = ""] = detail.split(/\r?\n\s*\r?\n/, 1);
  const [title, ...entries] = copy.split(/\r?\n/, 4);
  const version = title?.match(/^What's new in (\S+)$/)?.[1];
  const highlights = entries.flatMap((line) => {
    const subject = line.match(/^- [0-9a-f]+ (.+)$/i)?.[1]?.trim();
    return subject ? [subject.slice(0, 300)] : [];
  });
  return { version, highlights };
}

const intro = 2;
const slide = 5;
const fps = 24;

export const clipSeconds = (count: number) => intro + slide * count;

function headline(ctx: CanvasRenderingContext2D, text: string) {
  const words = text.split(/\s+/);
  for (const size of [84, 72, 60, 50]) {
    ctx.font = `${size}px Georgia, serif`;
    const rows: string[] = [];
    let row = "";
    for (const word of words) {
      const next = row ? `${row} ${word}` : word;
      if (ctx.measureText(next).width <= 1096) {
        row = next;
        continue;
      }
      if (row) rows.push(row);
      row = word;
      if (rows.length === 4 || ctx.measureText(word).width > 1096) break;
    }
    const fits = rows.length < 4 && ctx.measureText(row).width <= 1096;
    if (!fits && size > 50) continue;
    if (rows.length < 4) rows.push(row);
    if (!fits) {
      const last = Array.from(rows.pop() ?? "");
      while (ctx.measureText(last.join("") + "…").width > 1096) last.pop();
      rows.push(last.join("").trimEnd() + "…");
    }
    return { rows, font: ctx.font, leading: size * 1.17 };
  }
  throw new Error("Missing headline layout");
}

function compose(ctx: CanvasRenderingContext2D, version: string, highlights: string[]) {
  const pages = highlights.map((text) => headline(ctx, text));
  const paper = "#fff9e9";
  const ink = "#132d30";
  const accent = "#ff7959";
  return (seconds: number) => {
    const index = Math.min(pages.length - 1, Math.floor((seconds - intro) / slide));
    const page = pages[index];
    const time = page ? seconds - intro - index * slide : seconds;
    const settle = Math.pow(1 - Math.min(1, time / 0.42), 3);
    ctx.fillStyle = page ? ink : paper;
    ctx.fillRect(0, 0, 1280, 720);
    ctx.fillStyle = page ? paper : ink;
    ctx.font = '600 26px "Segoe UI", sans-serif';
    ctx.fillText("RELEASE   /   HIGHLIGHTS", 92, 98);
    ctx.fillRect(92, 130, 1096, 2);
    if (page) {
      ctx.textAlign = "right";
      ctx.fillText(version, 1188, 98, 640);
      ctx.textAlign = "left";
      ctx.font = page.font;
      const top = 394 - ((page.rows.length - 1) * page.leading) / 2;
      page.rows.forEach((line, i) => ctx.fillText(line, 92, top + i * page.leading + 20 * settle));
      ctx.font = '26px "Consolas", monospace';
      ctx.fillStyle = accent;
      ctx.fillText(`0${index + 1}  /  0${pages.length}`, 92, 629);
      const width = (912 - 12 * (pages.length - 1)) / pages.length;
      for (let i = 0; i < pages.length; i++) {
        const x = 276 + (width + 12) * i;
        ctx.fillStyle = "#426062";
        ctx.fillRect(x, 616, width, 5);
        ctx.fillStyle = accent;
        ctx.fillRect(x, 616, width * Math.min(1, Math.max(0, index - i + time / slide)), 5);
      }
    } else {
      ctx.font = "italic 142px Georgia, serif";
      ctx.fillText("What’s new", 86, 392, 792);
      ctx.font = '52px "Consolas", monospace';
      ctx.fillText(version, 92, 496, 770);
      ctx.fillStyle = accent;
      for (let i = 0; i < 3; i++) {
        const height = (130 + i * 88) * (1 - settle * 0.7);
        ctx.fillRect(944 + i * 86, 496 - height, 70, height);
      }
    }
  };
}

export async function recordHighlights(
  version: string,
  highlights: string[],
  mimeType: string,
  signal: AbortSignal,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let timer: number | undefined;
  let timeout: number | undefined;
  const events = new AbortController();
  try {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return null;
    const draw = compose(ctx, version, highlights);
    draw(0);
    stream = canvas.captureStream(fps);
    const capture = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 });
    recorder = capture;
    const duration = clipSeconds(highlights.length);
    return await new Promise<Blob | null>((resolve) => {
      const chunks: Blob[] = [];
      const fail = () => resolve(null);
      let finished = false;
      signal.addEventListener("abort", fail, { signal: events.signal });
      document.addEventListener("visibilitychange", fail, { signal: events.signal });
      capture.onerror = fail;
      capture.ondataavailable = ({ data }) => {
        if (data.size) chunks.push(data);
      };
      capture.onstop = () =>
        resolve(finished && chunks.length ? new Blob(chunks, { type: mimeType }) : null);
      capture.start();
      const start = performance.now();
      timer = window.setInterval(() => {
        const seconds = (performance.now() - start) / 1000;
        if (seconds < duration) {
          draw(seconds);
        } else if (capture.state === "recording") {
          finished = true;
          window.clearInterval(timer);
          capture.stop();
        }
      }, 1000 / fps);
      timeout = window.setTimeout(fail, (duration + 5) * 1000);
    });
  } finally {
    events.abort();
    window.clearInterval(timer);
    window.clearTimeout(timeout);
    if (recorder?.state === "recording") recorder.stop();
    stream?.getTracks().forEach((track) => track.stop());
    releaseCanvasMemory(canvas);
  }
}
