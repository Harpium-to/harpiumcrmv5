import { describe, expect, it } from "vitest";
import {
  validateSequenceSteps,
  validateStepsForActivation,
  validateTriggerForActivation,
  waitMinutes,
} from "./validate";

describe("validateStepsForActivation", () => {
  it("rejects empty or missing step lists", () => {
    expect(validateStepsForActivation([])).toEqual([
      { path: "steps", message: "uma automação ativa precisa de pelo menos um passo" },
    ]);
    expect(
      validateStepsForActivation(undefined as unknown as never[]),
    ).toEqual([
      { path: "steps", message: "uma automação ativa precisa de pelo menos um passo" },
    ]);
  });

  it("passes a fully-populated step set", () => {
    const issues = validateStepsForActivation([
      { step_type: "send_message", step_config: { text: "hi" } },
      {
        step_type: "wait",
        step_config: { amount: 5, unit: "minutes" },
      },
      { step_type: "add_tag", step_config: { tag_id: "tag-uuid" } },
      { step_type: "close_conversation", step_config: {} },
    ]);
    expect(issues).toEqual([]);
  });

  it("flags every required field that is missing", () => {
    const issues = validateStepsForActivation([
      { step_type: "send_message", step_config: { text: "  " } },
      { step_type: "send_template", step_config: {} },
      { step_type: "add_tag", step_config: { tag_id: "" } },
    ]);
    expect(issues.map((i) => i.path)).toEqual([
      "steps[0].text",
      "steps[1].template_name",
      "steps[2].tag_id",
    ]);
  });

  it("checks wait amount and unit boundaries", () => {
    const issues = validateStepsForActivation([
      { step_type: "wait", step_config: { amount: 0, unit: "minutes" } },
      { step_type: "wait", step_config: { amount: 5, unit: "seconds" } },
      { step_type: "wait", step_config: { amount: -1, unit: "hours" } },
      {
        step_type: "wait",
        step_config: { amount: Number.POSITIVE_INFINITY, unit: "days" },
      },
    ]);
    expect(issues.map((i) => i.path)).toEqual([
      "steps[0].amount",
      "steps[1].unit",
      "steps[2].amount",
      "steps[3].amount",
    ]);
  });

  it("validates webhook URLs", () => {
    const good = validateStepsForActivation([
      {
        step_type: "send_webhook",
        step_config: { url: "https://hooks.example.com/in" },
      },
    ]);
    expect(good).toEqual([]);

    const noUrl = validateStepsForActivation([
      { step_type: "send_webhook", step_config: {} },
    ]);
    expect(noUrl.map((i) => i.message)).toContain("informe a URL do webhook");

    const wrongProtocol = validateStepsForActivation([
      {
        step_type: "send_webhook",
        step_config: { url: "ftp://files.example.com" },
      },
    ]);
    expect(wrongProtocol.map((i) => i.message)).toContain(
      "a URL do webhook precisa usar http ou https",
    );

    const garbage = validateStepsForActivation([
      { step_type: "send_webhook", step_config: { url: "not a url" } },
    ]);
    expect(garbage.map((i) => i.message)).toContain(
      "a URL do webhook não é válida",
    );
  });

  it("validates assign_conversation only when mode is 'specific'", () => {
    const roundRobinNoAgent = validateStepsForActivation([
      {
        step_type: "assign_conversation",
        step_config: { mode: "round_robin" },
      },
    ]);
    expect(roundRobinNoAgent).toEqual([]);

    const specificMissingAgent = validateStepsForActivation([
      { step_type: "assign_conversation", step_config: { mode: "specific" } },
    ]);
    expect(specificMissingAgent.map((i) => i.path)).toEqual([
      "steps[0].agent_id",
    ]);
  });

  it("flags create_deal when required fields are missing", () => {
    const issues = validateStepsForActivation([
      { step_type: "create_deal", step_config: {} },
    ]);
    expect(issues.map((i) => i.path).sort()).toEqual([
      "steps[0].pipeline_id",
      "steps[0].stage_id",
      "steps[0].title",
    ]);
  });

  it("validates send_buttons / send_list interactive payloads", () => {
    const good = validateStepsForActivation([
      {
        step_type: "send_buttons",
        step_config: {
          kind: "buttons",
          body: "Pick one",
          buttons: [{ id: "yes", title: "Yes" }],
        },
      },
    ]);
    expect(good).toEqual([]);

    const tooMany = validateStepsForActivation([
      {
        step_type: "send_buttons",
        step_config: {
          kind: "buttons",
          body: "Pick one",
          buttons: [
            { id: "a", title: "A" },
            { id: "b", title: "B" },
            { id: "c", title: "C" },
            { id: "d", title: "D" },
          ],
        },
      },
    ]);
    expect(tooMany.map((i) => i.path)).toEqual(["steps[0].interactive"]);
  });

  it("flags update_contact_field when field or value is missing", () => {
    const issues = validateStepsForActivation([
      { step_type: "update_contact_field", step_config: { field: "name" } },
      {
        step_type: "update_contact_field",
        step_config: { field: "", value: "x" },
      },
    ]);
    expect(issues.map((i) => i.path)).toEqual([
      "steps[0].value",
      "steps[1].field",
    ]);
  });

  it("recursively walks condition branches with stable dot-paths", () => {
    const issues = validateStepsForActivation([
      {
        step_type: "condition",
        step_config: { subject: "tag", operand: "vip" },
        branches: {
          yes: [{ step_type: "add_tag", step_config: { tag_id: "" } }],
          no: [
            {
              step_type: "send_message",
              step_config: { text: "" },
            },
          ],
        },
      },
    ]);
    expect(issues.map((i) => i.path)).toEqual([
      "steps[0].yes.steps[0].tag_id",
      "steps[0].no.steps[0].text",
    ]);
  });

  it("reports an issue for unknown step types", () => {
    const issues = validateStepsForActivation([
      { step_type: "do_a_barrel_roll", step_config: {} },
    ]);
    expect(issues).toEqual([
      { path: "steps[0]", message: "tipo de passo desconhecido: do_a_barrel_roll" },
    ]);
  });

  it("flags condition subject/operand independently", () => {
    const issues = validateStepsForActivation([
      { step_type: "condition", step_config: {} },
    ]);
    expect(issues.map((i) => i.path).sort()).toEqual([
      "steps[0].operand",
      "steps[0].subject",
    ]);
  });
});

describe("validateTriggerForActivation", () => {
  it("accepts a valid keyword_match config", () => {
    expect(
      validateTriggerForActivation("keyword_match", {
        keywords: ["hello", "hi"],
        match_type: "exact",
      }),
    ).toEqual([]);
  });

  it("rejects keyword_match with empty keyword array", () => {
    const issues = validateTriggerForActivation("keyword_match", {
      keywords: [],
      match_type: "exact",
    });
    expect(issues.map((i) => i.path)).toContain("trigger.keywords");
  });

  it("rejects keyword_match with whitespace-only entries", () => {
    const issues = validateTriggerForActivation("keyword_match", {
      keywords: ["hi", "   "],
      match_type: "contains",
    });
    expect(issues.map((i) => i.message)).toContain(
      "as palavras-chave não podem ficar vazias",
    );
  });

  it("rejects keyword_match with an unknown match_type", () => {
    const issues = validateTriggerForActivation("keyword_match", {
      keywords: ["hi"],
      match_type: "fuzzy",
    });
    expect(issues.map((i) => i.path)).toContain("trigger.match_type");
  });

  it("accepts keyword_match with a missing match_type (defaults to contains)", () => {
    expect(
      validateTriggerForActivation("keyword_match", { keywords: ["hi"] }),
    ).toEqual([]);
  });

  // A1.3: it never fired, so it can never be switched on.
  it("refuses time_based triggers, with or without a schedule", () => {
    for (const cfg of [{}, { schedule: "0 9 * * *" }]) {
      const issues = validateTriggerForActivation("time_based", cfg);
      expect(issues).toHaveLength(1);
      expect(issues[0].path).toBe("trigger");
    }
  });

  it("checks the follow-up trigger (customer_silent)", () => {
    expect(validateTriggerForActivation("customer_silent", { amount: 2, unit: "days" })).toEqual([]);
    expect(validateTriggerForActivation("customer_silent", { amount: 30, unit: "minutes" }).length).toBeGreaterThan(0);
    expect(validateTriggerForActivation("customer_silent", { amount: 91, unit: "days" }).length).toBeGreaterThan(0);
    expect(
      validateTriggerForActivation("customer_silent", { amount: 1, unit: "days", tag_ids: ["nope"] }).length,
    ).toBeGreaterThan(0);
  });

  it("needs a stage for the funnel triggers", () => {
    expect(validateTriggerForActivation("deal_stage_entered", {}).length).toBeGreaterThan(0);
    expect(
      validateTriggerForActivation("deal_stage_entered", { stage_id: "11111111-1111-4111-8111-111111111111" }),
    ).toEqual([]);
    expect(validateTriggerForActivation("deal_stuck", { stage_id: "11111111-1111-4111-8111-111111111111", amount: 30, unit: "minutes" }).length).toBeGreaterThan(0);
    expect(validateTriggerForActivation("deal_won", {})).toEqual([]);
  });

  it("checks date_reached", () => {
    expect(validateTriggerForActivation("date_reached", { source: "deal_won", days: 30 })).toEqual([]);
    expect(validateTriggerForActivation("date_reached", { source: "contact_field", days: 0 }).length).toBeGreaterThan(0);
    expect(validateTriggerForActivation("date_reached", { source: "other", days: 0 }).length).toBeGreaterThan(0);
  });

  it("requires tag_id on tag_added triggers", () => {
    expect(validateTriggerForActivation("tag_added", {})).toEqual([
      { path: "trigger.tag_id", message: "informe a etiqueta" },
    ]);
    expect(
      validateTriggerForActivation("tag_added", { tag_id: "tag-uuid" }),
    ).toEqual([]);
  });

  it("requires reply_ids on interactive_reply triggers", () => {
    expect(validateTriggerForActivation("interactive_reply", {})).toEqual([
      { path: "trigger.reply_ids", message: "informe pelo menos um ID de resposta" },
    ]);
    expect(
      validateTriggerForActivation("interactive_reply", { reply_ids: ["yes", "no"] }),
    ).toEqual([]);
    const empties = validateTriggerForActivation("interactive_reply", {
      reply_ids: ["yes", "  "],
    });
    expect(empties.map((i) => i.message)).toContain(
      "os IDs de resposta não podem ficar vazios",
    );
  });

  it("does not flag unknown trigger types (handled elsewhere)", () => {
    expect(validateTriggerForActivation("some_future_trigger", {})).toEqual([]);
  });
});

describe("sequences (manual trigger)", () => {
  const msg = (text: string) => ({ step_type: "send_message", step_config: { text } });
  const wait = (amount: number, unit: string) => ({ step_type: "wait", step_config: { amount, unit } });

  it("accepts messages with a wait of at least a minute between them", () => {
    expect(validateSequenceSteps([msg("a"), wait(1, "minutes"), msg("b"), wait(2, "days"), msg("c")])).toEqual([]);
    // Actions between messages are fine; they don't count as messages.
    expect(
      validateSequenceSteps([
        msg("a"),
        { step_type: "add_tag", step_config: { tag_id: "t" } },
        wait(1, "hours"),
        msg("b"),
      ]),
    ).toEqual([]);
  });

  it("refuses two messages in a row", () => {
    const issues = validateSequenceSteps([msg("a"), msg("b")]);
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toBe("steps[1]");
    expect(issues[0].message).toMatch(/pelo menos 1 minuto/);
  });

  it("refuses conditions and a sequence without messages", () => {
    expect(
      validateSequenceSteps([msg("a"), { step_type: "condition", step_config: {} }]).map((i) => i.path),
    ).toEqual(["steps[1]"]);
    expect(validateSequenceSteps([wait(1, "days")]).map((i) => i.path)).toEqual(["steps"]);
  });

  it("applies only to the manual trigger", () => {
    const backToBack = [msg("a"), msg("b")];
    expect(validateStepsForActivation(backToBack)).toEqual([]);
    expect(validateStepsForActivation(backToBack, "new_message_received")).toEqual([]);
    expect(validateStepsForActivation(backToBack, "manual")).toHaveLength(1);
  });

  it("measures waits in minutes", () => {
    expect(waitMinutes({ amount: 2, unit: "hours" })).toBe(120);
    expect(waitMinutes({ amount: 1, unit: "days" })).toBe(1440);
    expect(waitMinutes({ amount: 0, unit: "days" })).toBe(0);
    expect(waitMinutes({ amount: 5, unit: "weeks" })).toBe(0);
    expect(waitMinutes(null)).toBe(0);
  });
});

describe('lead_received + agent_handoff', () => {
  it('accepts any combination of optional filters', () => {
    expect(validateTriggerForActivation('lead_received', {})).toEqual([])
    expect(
      validateTriggerForActivation('lead_received', {
        origens: ['quiz-planejados'],
        etiquetas: ['rota-a'],
        rota: 'a',
      }),
    ).toEqual([])
  })

  it('refuses an unknown route or a non-list filter', () => {
    expect(validateTriggerForActivation('lead_received', { rota: 'D' })[0]?.path).toBe('trigger.rota')
    expect(validateTriggerForActivation('lead_received', { etiquetas: 'rota-a' })[0]?.path).toBe(
      'trigger.etiquetas',
    )
  })

  it('knows the agent handoff step', () => {
    const step = (cfg: Record<string, unknown>) => [{ step_type: 'agent_handoff', step_config: cfg }]
    expect(validateStepsForActivation(step({ role: 'sdr' }))).toEqual([])
    expect(validateStepsForActivation(step({}))).toEqual([])
    expect(validateStepsForActivation(step({ role: 'Drop Table' }))[0]?.path).toBe('steps[0].role')
  })
})
