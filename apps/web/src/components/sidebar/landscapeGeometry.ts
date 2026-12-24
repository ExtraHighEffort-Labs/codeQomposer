// Project keys stay on this device. The same key always produces the same skyline.
export function landscapeGeometry(key: string) {
  let seed = 73;
  for (const ch of key) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const hue = key ? 150 + Math.floor(next() * 175) : 188;
  const sun = key ? Math.round(72 + next() * 156) : 191;
  const ridge = (points: number[], roughness: number, woods = 0, width = 300) => {
    const altitude = (x: number) => {
      const t = (x / (width + 1)) * (points.length - 1);
      const i = Math.floor(t);
      return points[i]! + (points[i + 1]! - points[i]!) * (t - i);
    };
    let path = "M0 300";
    const shift = next() * 20;
    for (let x = 0; x <= width; x += 2) {
      const y = Math.round(
        altitude(x) +
          roughness * (Math.sin(x / 9 + shift) * 2 + Math.sin(x / 3.3 - shift) + 2 * next()),
      );
      path += "L" + x + " " + y;
      if (woods && next() > 0.2) {
        const h = 2 + Math.round(woods * next());
        path += "l1 -" + h + " 1 " + h;
      }
    }
    return path + "L" + width + " 300Z";
  };
  return { hue, sun, next, ridge };
}
