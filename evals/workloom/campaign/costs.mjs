const credits = (event) => (event.data?.cost?.amount ?? 0) / 1e9;
const round = (value) => Number(value.toFixed(3));
const perMillion = (amount, tokens) => tokens > 0 ? Number((amount / (tokens / 1e6)).toFixed(2)) : null;

export function classifyToolCall(call) {
  const name = call.data?.toolName ?? '';
  const args = typeof call.data?.arguments === 'string' ? call.data.arguments
    : JSON.stringify(call.data?.arguments ?? {});
  if (/^(?:functions\.)?task$/.test(name)) return 'dispatch-task';
  if (/read_agent|list_agents|write_agent/.test(name)) return 'poll-agent';
  if (name === 'skill') return 'skill-load';
  if (/view|rg|grep|glob/.test(name)) return 'read-explore';
  if (/apply_patch|edit|create/.test(name)) return 'edit';
  if (/powershell|bash|shell/.test(name)) {
    if (/swarm\.mjs|advisor\.mjs/.test(args)) return 'ledger';
    if (/check\.mjs|checks\.mjs/.test(args)) return 'final-check';
    if (/node --test|npm(\.cmd)? (run )?test|playwright/.test(args)) return 'focused-test';
    if (/\bgit\b/.test(args)) return 'git';
    if (/Get-Content|cat |type |Select-String|ls |dir |Get-ChildItem/.test(args)) return 'read-explore';
    return 'shell-other';
  }
  return `other:${name}`;
}

// Attributes each controller inference to the tool categories whose results formed its new input.
export function costBreakdown(records) {
  return records.filter((record) => Array.isArray(record.trajectory?.events)).map((record) => {
    const events = record.trajectory.events;
    const categories = {}, resultChars = {}, callById = new Map(), workers = {};
    let pending = ['initial-prompt'];
    for (const event of events) {
      if (event.agentId) continue;
      if (event.type === 'tool_call') {
        const category = classifyToolCall(event);
        callById.set(event.data?.toolCallId, category);
        pending.push(category);
      } else if (event.type === 'tool_result') {
        const category = callById.get(event.data?.toolCallId) ?? 'unknown';
        const text = typeof event.data?.result === 'string' ? event.data.result
          : JSON.stringify(event.data?.result ?? '');
        resultChars[category] = (resultChars[category] ?? 0) + text.length;
      } else if (event.type === 'token_usage') {
        const key = [...new Set(pending)].join('+') || 'reasoning-continuation';
        const bucket = categories[key] ??= { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0 };
        bucket.turns++;
        bucket.inputTokens += event.data?.inputTokens ?? 0;
        bucket.outputTokens += event.data?.outputTokens ?? 0;
        bucket.credits += credits(event);
        pending = [];
      }
    }
    const usage = events.filter((event) => event.type === 'token_usage' && !event.agentId);
    for (const event of events.filter((item) => item.type === 'token_usage' && item.agentId)) {
      const worker = workers[event.agentId] ??= { calls: 0, inputTokens: 0, outputTokens: 0, credits: 0,
        model: event.data?.model ?? null };
      worker.calls++;
      worker.inputTokens += event.data?.inputTokens ?? 0;
      worker.outputTokens += event.data?.outputTokens ?? 0;
      worker.credits += credits(event);
    }
    const controllerCredits = usage.reduce((sum, event) => sum + credits(event), 0);
    const controllerInput = usage.reduce((sum, event) => sum + (event.data?.inputTokens ?? 0), 0);
    return { case: record.stimulus, variant: record.variant, runId: record.runId,
      controllerTurns: usage.length, firstTurnInput: usage[0]?.data?.inputTokens ?? null,
      maxTurnInput: usage.length ? Math.max(...usage.map((event) => event.data?.inputTokens ?? 0)) : null,
      controllerCredits: round(controllerCredits),
      controllerCreditsPerMillionInput: perMillion(controllerCredits, controllerInput),
      workers: Object.values(workers).map((worker) => ({ ...worker, credits: round(worker.credits),
        creditsPerMillionInput: perMillion(worker.credits, worker.inputTokens) })),
      skills: events.filter((event) => event.type === 'skill_activation' && !event.agentId)
        .map((event) => ({ name: (event.data?.name ?? '').replace(/-[0-9a-f]{12}$/, ''),
          chars: event.data?.content?.length ?? 0 })),
      toolResultChars: resultChars,
      byPrecedingTool: Object.entries(categories).sort((a, b) => b[1].credits - a[1].credits)
        .map(([category, value]) => ({ category, ...value, credits: round(value.credits) })) };
  });
}
