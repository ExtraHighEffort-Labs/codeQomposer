// A hold in the brief takes precedence over the default, including on the first manual Swarm turn.
export function requestsDispatchHold(prompt: string): boolean {
  const text = prompt.replace(/\s+/g, " ");
  return (
    /\b(?:wait|pause|hold|stop|until|unless)\b/i.test(text) ||
    /\b(?:before (?:you )?(?:start|dispatch|launch)|only (?:start|dispatch|launch|after)|after I|my (?:approval|go[- ]?ahead|sign[- ]?off)|(?:need|require|await|pending|for|get) (?:approval|confirmation)|(?:ask|let) me|(?:plan|spec) (?:first|only)|auto[- ]?dispatch (?:off|disabled))\b/i.test(
      text,
    ) ||
    /\b(?:no|not|never|don['’]t|without|avoid|disable|stop|skip)\b[^.!?\n]{0,60}\b(?:start|run|dispatch|launch|send|spawn|delegat|swarm|(?:sub[- ]?)?agents?|tasks?|workers?|parallel)/i.test(
      text,
    )
  );
}
