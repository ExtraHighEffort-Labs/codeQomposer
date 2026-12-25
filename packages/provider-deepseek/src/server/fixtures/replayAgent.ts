// oxlint-disable effecttsgo/node-builtin-import -- a stand-in for the adapter that runs as its own process, without Effect.
/** Answers like the DeepSeek Harness adapter, with the frames recorded from the real one. */
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeReadline from "node:readline";

type Json = Record<string, any>;

const recording: Json = JSON.parse(
  NodeFS.readFileSync(new URL("./recording.json", import.meta.url), "utf8"),
);
const directory = process.env["REPLAY_AGENT_DIR"] ?? "";
const file = (name: string) => `${directory}/${name}`;
const accounts = () => JSON.parse(NodeFS.readFileSync(file("status.json"), "utf8")) as Json;

const write = (message: Json) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const withWorkspace = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value).replaceAll(
      "<workspace>",
      JSON.stringify(directory.replaceAll("\\", "/")).slice(1, -1),
    ),
  ) as Json;
const update = (params: Json) => {
  // The recording ran with other settings than the test chose.
  const isSettings = params["update"].sessionUpdate === "config_option_update";
  const current = isSettings
    ? { ...params, update: { ...params["update"], configOptions } }
    : params;
  write({ method: "session/update", params: withWorkspace(current) });
};

let configOptions: ReadonlyArray<Json> = recording["newSession"].configOptions;
/** The recorded conversation is held by another app. */
const isOpenElsewhere = () => NodeFS.existsSync(file("open-elsewhere"));
/** Harness keeps a conversation's options, so they outlive this process. */
const savedOptions = (): ReadonlyArray<Json> =>
  NodeFS.existsSync(file("options.json"))
    ? JSON.parse(NodeFS.readFileSync(file("options.json"), "utf8"))
    : recording["fork"].resume.configOptions;
let waitingForSteer: ReadonlyArray<Json> = [];
let callback: { readonly server: NodeHttp.Server; readonly id: unknown } | undefined;

const STATE = "synthetic-state";

function signIn(id: unknown) {
  const server = NodeHttp.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/oauth/callback" || url.searchParams.get("state") !== STATE) {
      response.writeHead(400).end();
      return;
    }
    NodeFS.writeFileSync(
      file("status.json"),
      JSON.stringify({
        state: "authenticated",
        accounts: [{ label: "DeepSeek account", active: true }],
      }),
    );
    response.writeHead(302, { location: "https://platform.deepseek.com/dsh/authorized" }).end();
    server.close();
    write({ method: "elicitation/complete", params: { elicitationId: "page-1" } });
    write({ id, result: {} });
  });
  callback = { server, id };
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    NodeFS.writeFileSync(
      file("callback.txt"),
      `http://127.0.0.1:${port}/oauth/callback?code=synthetic-code&state=${STATE}`,
    );
    write({
      id: "ask-1",
      method: "elicitation/create",
      params: {
        mode: "url",
        requestId: id,
        elicitationId: "page-1",
        url: "https://platform.deepseek.com/dsh/authorize?id=synthetic",
        message: "Sign in to DeepSeek.",
      },
    });
  });
}

function prompt(id: unknown, params: Json) {
  const text = params["prompt"].map((block: Json) => block["text"] ?? "").join("\n");
  const name = Object.keys(recording["turns"]).find((turn) => text.includes(`replay ${turn}`));
  const frames: ReadonlyArray<Json> = recording["turns"][name ?? "meter"];
  const accepted = frames.findIndex((frame) => frame["update"].sessionUpdate === "user_message");
  for (const frame of frames.slice(0, accepted + 1)) update(frame);
  write({ id, result: { messageId: frames[accepted]?.["update"].messageId } });
  const rest = frames.slice(accepted + 1);
  const steered = rest.findIndex((frame) => frame["update"].sessionUpdate === "user_message");
  const now = steered === -1 ? rest : rest.slice(0, steered);
  for (const frame of now) update(frame);
  waitingForSteer = rest.slice(now.length);
}

const answers: Record<string, (id: unknown, params: Json) => unknown> = {
  initialize: (_id, params) => ({
    ...recording["initialize"],
    authMethods: params["capabilities"]?.elicitation?.url
      ? [{ type: "agent", methodId: "deepseek-account", name: "Sign in with DeepSeek" }]
      : [],
  }),
  "auth/status": () => accounts(),
  "auth/logout": () => {
    NodeFS.writeFileSync(file("status.json"), JSON.stringify({ state: "unauthenticated" }));
    return {};
  },
  "session/new": () =>
    isOpenElsewhere()
      ? { ...recording["newSession"], sessionId: "00000000-0000-4000-8000-000000000099" }
      : recording["newSession"],
  "session/resume": (_id, params) => {
    configOptions = savedOptions();
    for (const frame of params["replayFrom"] ? recording["fork"].replay : []) update(frame);
    return { ...recording["fork"].resume, configOptions };
  },
  "session/fork": () => recording["fork"].result,
  "session/close": () => ({}),
  "session/set_config_option": (_id, params) => {
    configOptions = configOptions.map((option) =>
      option["configId"] === params["configId"]
        ? { ...option, currentValue: params["value"] }
        : option,
    );
    NodeFS.writeFileSync(file("options.json"), JSON.stringify(configOptions));
    return { configOptions };
  },
  "_session/steering": () => {
    if (waitingForSteer.length === 0) return { outcome: "promptRequired" };
    for (const frame of waitingForSteer) setImmediate(() => update(frame));
    waitingForSteer = [];
    return recording["steer"];
  },
};

NodeReadline.createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params = {} } = JSON.parse(line) as Json;
    if (!method) return;
    NodeFS.appendFileSync(
      file("requests.ndjson"),
      `${JSON.stringify({ method, params, apiKey: process.env["DEEPSEEK_API_KEY"] !== undefined, allowsApiKey: process.env["DSH_ACP_ALLOW_API_KEY"] === "1", home: process.env["DSH_HOME"] })}\n`,
    );
    if (method === "auth/login") return signIn(id);
    if (method === "$/cancel_request" && callback) {
      callback.server.close();
      return write({ id: callback.id, error: { code: -32800, message: "Request cancelled" } });
    }
    if (method === "session/prompt") return prompt(id, params);
    const answer = answers[method];
    if (id === undefined) return;
    if (method === "session/resume" && isOpenElsewhere()) {
      return write({
        id,
        error: {
          code: -32600,
          message: "Invalid request: Session is already open in another connection.",
        },
      });
    }
    write(
      answer
        ? { id, result: withWorkspace(answer(id, params)) }
        : { id, error: { code: -32601, message: "Method not found" } },
    );
  })
  .on("close", () => process.exit(0));
