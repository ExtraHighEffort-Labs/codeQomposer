// Quoted text and code are examples of wording, never instructions.
const EXAMPLES =
  /```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?<!\w)'[^'\n]*'(?!\w)|^[ \t]*>.*$/gm;
// Unquoted UI copy ends at punctuation or a joining word, so an instruction after it still counts.
const UI_COPY =
  /(\b(?:text|label|message|copy|caption|tooltip|placeholder|heading|banner|button|toast)\b[^.!?;:\n]{0,30}\b(?:says?|reads?)[ \t]*:)(?:(?!\b(?:and|then|but)\b)[^.!?;,\n])*/gi;
const withoutExamples = (text: string) =>
  text.replace(EXAMPLES, " example ").replace(UI_COPY, "$1 example ");
const LEAD_IN =
  /^(?:(?:please|and|then|but|also|actually|instead|so|ok|okay|now|just|first|however|never ?mind|make sure to|i (?:want|need) you to|you (?:should|can|may)|(?:can|could|would) you)\b\s*)+/;

const VERB = "(?:start|begin|launch|dispatch|proceed|build)";
const LAUNCH = "(?:start|begin|launch|dispatch|build)(?:ing)?";
const HELPERS = "(?:work(?:ers?)?|(?:sub-?)?agents?|tasks?|swarm|anything)";
const APPROVAL = "(?:approval|confirmation|sign[- ]?off|go[- ]?ahead|ok|okay)";
const DECIDE =
  "(?:(?:have )?(?:approved?|confirm(?:ed)?|say|said|ok|okay|signed? off|review(?:ed)?|give|tell))";
const DOCUMENT = "(?:spec|specification|plan|planning|design)";
const HUMAN = "(?:(?:my|our|the|explicit|human|manual|written|final) )*";
// Approval by the person writing, as opposed to a rule about the product's own users.
const GATE = `(?:(?:until|before|unless) (?:i|we)(?:'ve)? ${DECIDE}\\b|(?:until|before|without) (?:(?:my|our|explicit|human) )+(?:${APPROVAL}|review)\\b)`;

// A start has to be the whole clause, so a "Start now" button is not one.
const START = new RegExp(
  `^(?:(?:go ahead|(?:${VERB}(?: (?:it|this|them|the (?:work|tasks|workers|agents)|work|building))? (?:now|immediately|right away|straight away)))$|(?:no need to|don't) wait\\b)`,
);

const HOLDS = [
  // Refusing to launch.
  `^(?:do not|don't|never) (?:code|implement|edit|change|make|modify|touch|write|ship|do)\\b.*\\b(?:until|before) (?:i|we)(?:'ve)? ${DECIDE}\\b`,
  `^(?:do not|don't|never) (?:code|implement|edit|make (?:any )?changes|write (?:any )?code)(?: (?:anything )?(?:yet|now|before approval|without (?:my )?approval))?$`,
  `^(?:do not|don't|never) (?:automatically |auto[- ]?)?(?:start|begin|launch|dispatch|build)(?:$| (?:any ?)?(?:the )?(?:${HELPERS}|it|this|yet|now|building|until|before|without my)\\b)`,
  `^(?:do not|don't|never) (?:use|spawn|run|send|delegate to|create) (?:any |the )?${HELPERS}(?:$| (?:yet|now|until|before)\\b)`,
  `^(?:do not|don't|never) (?:let )?(?:the )?${HELPERS} (?:start|run|launch)\\b`,
  `^no (?:${HELPERS}|launch(?:es)?|dispatch(?:ing)?)(?:$| (?:yet|until|before)\\b)`,
  `\\bwithout (?:starting|launching|dispatching) (?:any |the )?${HELPERS}\\b`,
  `\\b(?:no|disable|without|turn off) auto[- ]?dispatch|\\bauto[- ]?dispatch (?:off|disabled)\\b`,
  `^not yet$`,
  `^no (?:coding|implementation)(?: yet$| ${GATE})`,
  `^no (?:code|edits|(?:code )?changes) ${GATE}`,
  `^no (?:${HELPERS}|code) (?:(?:may|can|should|will) )?(?:starts?|runs?|launch(?:es)?|is dispatched) ${GATE}`,
  `^(?:do not|don't|never) let (?:anyone|anybody|(?:(?:any|the) )?${HELPERS}) (?:write (?:any )?code|code|implement|start|begin|build)(?:$| yet\\b| ${GATE})`,
  `^nothing (?:runs|starts|launches|ships|gets (?:built|started|dispatched)|is (?:built|dispatched)) ${GATE}`,
  `^(?:i (?:want|need|would like) to|i'd like to|i'll|let me) (?:see|review|check|approve|read) (?:the )?${DOCUMENT} before\\b.*\\b(?:${HELPERS}|starts?|dispatch|launch|build|cod(?:e|ing))\\b`,
  // Waiting for a person or for the spec.
  `^(?:i (?:want|need|would like) to |i'd like to |let me )?(?:review|see|check|approve) (?:the )?${DOCUMENT} first$`,
  `^(?:pause|stop|wait) to (?:show|send|give) me (?:the )?${DOCUMENT}\\b`,
  `^(?:wait|pause|hold|stop)(?: (?:here|there|off|on|for now))?(?: to ${LAUNCH})? (?:(?:until|till) (?:i\\b|we\\b|my\\b|approved|approval|confirmed|told)|for (?:me\\b|my\\b|us\\b|${HUMAN}(?:${APPROVAL}|review)|the go[- ]?ahead|a go[- ]?ahead)|(?:after|once|at|before) (?:the )?(?:${DOCUMENT}\\b|${LAUNCH}|you ${LAUNCH}))`,
  `^(?:wait|pause|hold|stop) to ${LAUNCH}`,
  `^(?:hold|pause|stop) (?:off )?(?:on )?(?:all |the )*(?:${HELPERS}|launch(?:es)?|dispatch)(?:$| (?:for (?:${HUMAN}(?:${APPROVAL}|review)|now|me)|until)\\b)`,
  `(?:\\b(?:start|begin|launch|dispatch|build(?:ing)?|proceed|wait|agents?|workers?|tasks?)\\b.*|^(?:only )?)\\b(?:until|after|once|before|unless) (?:i|we)(?:'ve)? ${DECIDE}\\b`,
  `^(?:only )?${LAUNCH}\\b.*\\b(?:after|with|on) my ${APPROVAL}\\b`,
  `^(?:wait(?: for)?|await|pending|get|require|need|ask for) my ${APPROVAL}\\b`,
  `^(?:wait for|await|get|require|need|ask for) ${HUMAN}${APPROVAL}(?:$| first\\b| before ${LAUNCH})`,
  `^(?:check(?: in)? with|ask|confirm with) me(?: first)?(?:$| before (?:you )?(?:${LAUNCH}|proceed))`,
  `^let me (?:review|check|approve|see|look(?: at| over)?|read|confirm)(?: (?:it|this|that|them|the (?:${DOCUMENT}|tasks)))?(?:$| first\\b| before\\b)`,
  `^(?:show|send|give) me\\b.*\\b${DOCUMENT}\\b.*\\bbefore\\b`,
  `^(?:let's |i'll )?(?:discuss|talk|review|check|confirm)\\b.*\\bbefore you ${LAUNCH}$`,
  // Spec first, work later.
  `^(?:(?:write|draft|create) )?(?:only )?(?:(?:the|a) )?(?:spec|plan)(?: it| this)? (?:only|first|for now)$`,
  `^only (?:spec|plan)(?: it| this)?$`,
  `^${VERB}(?: it| this| that)? later$`,
].map((pattern) => new RegExp(pattern));

// A bare "wait" can end a plan request. A list such as "play, pause, and stop" is different.
const BARE_HOLD = /^(?:wait|pause|hold|hold on|hold off|stop)$/;
const PLAN_THEN_HOLD =
  /\b(?:spec|plan)\s*(?:,\s*)?(?:and\s+)?(?:then\s+)?(?:wait|pause|hold|stop)\s*$/;

// The last clear instruction wins, so "start now" lifts an earlier hold and a later hold stands.
export function requestsDispatchHold(prompt: string): boolean {
  const brief = prompt.trim().replace(NEW_SWARM, "").replace(SWARM_THIS, "");
  const text = withoutExamples(brief).replace(/’/g, "'").toLowerCase();
  let held = false;
  for (const sentence of text.split(/[.!?;\n]+/)) {
    const clauses = sentence
      .split(/[,:()—–]|\s-\s|\b(?:and|then|but)\b/)
      .filter((part) => part.trim());
    for (const part of clauses) {
      const clause = part.replace(/\s+/g, " ").trim().replace(LEAD_IN, "");
      if (START.test(clause)) held = false;
      else if (HOLDS.some((hold) => hold.test(clause))) held = true;
      else if (BARE_HOLD.test(clause) && (clauses.length === 1 || PLAN_THEN_HOLD.test(sentence)))
        held = true;
    }
  }
  return held;
}

const POLITE = String.raw`^(?:(?:can|could|would) you\s+)?(?:please,?\s+)?`;
const SWARM_THIS = new RegExp(
  String.raw`${POLITE}(?:swarm this|split this(?: (?:task|work))? (?:across|among|between) (?:(?:[1-9]\d*|two|three|four|five|six|seven|eight|nine|ten) )?sub[- ]?agents)\b`,
  "i",
);
const NEW_SWARM = new RegExp(
  String.raw`${POLITE}(?:start|run|launch) (?:(?:a|(?:a )?new|another|(?:the )?next|a (?:second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))) swarm|swarm #\d+)\b(?!-\w)`,
  "i",
);

/** The person wants the agent itself to do this, or nothing at all. */
export const declinesSwarm = (text: string) =>
  /\b(?:do it yourself|never mind|nevermind|don['’]t swarm|do not swarm|just explain)\b/i.test(
    withoutExamples(text),
  );

// Only a direct request at the start of a message can enroll a lead and spend provider quota.
export function swarmRequest(prompt: string) {
  const text = prompt.trim();
  const next = NEW_SWARM.exec(text);
  const request = next ?? SWARM_THIS.exec(text);
  if (!request) return undefined;
  const rest = text.slice(request[0].length);
  const standalone = /^[ \t]*(?:,?\s*please)?[!?.]?$/i.test(rest);
  const withBrief =
    /^(?:[ \t]*(?:[:—–-]|\r?\n|[.!]\s+)|,?\s+and\s+(?!that\b)|[ ,]+(?:pause|wait|hold)\b)/i.test(
      rest,
    ) ||
    (next !== null &&
      /^,?\s+(?:to|for|that|on (?:the|this)|with [1-9]\d* workers?|please:)\s+\S/i.test(rest));
  if (!standalone && !withBrief) return undefined;
  if (declinesSwarm(rest)) return undefined;
  return { autoDispatch: !requestsDispatchHold(rest) };
}
