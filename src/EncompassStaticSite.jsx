import React, { useEffect, useMemo, useRef, useState } from "react";

const PROVIDERS = {
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-4o-mini",
    keyPlaceholder: "sk-...",
  },
  claude: {
    label: "Claude",
    defaultModel: "claude-sonnet-4-20250514",
    keyPlaceholder: "sk-ant-api03-...",
  },
};

const EXAMPLES = {
  health: {
    label: "Health Example",
    location: "Bansdroni",
    situation: "A patient cannot access clinic care for several days.",
    affected_people: "Residents and patients",
    possible_resolver: "Clinic, municipality health unit",
    extra_context: "No clear appointment path and no clear response so far.",
  },
  civic: {
    label: "Civic Example",
    location: "Bansdroni",
    situation: "Garbage has not been collected for more than two weeks.",
    affected_people: "Residents",
    possible_resolver: "Municipality or local council",
    extra_context: "No clear response so far.",
  },
};

const EMPTY_RESULT = {
  stage1: {
    stage: "capture",
    title: "",
    summary: "",
    pulses: [],
  },
  stage2: {
    stage: "semantic_roles",
    phrase_roles: [],
    roles: [],
  },
  stage3: {
    stage: "grounding",
    location: { semantic_name: "location", status: "unknown", reason: "" },
    targets: [],
    needs_human_confirmation: false,
  },
  stage4: {
    stage: "resolution_intentions",
    intentions: [],
    objects: [],
  },
  stage5: {
    stage: "candidate_cpux",
    candidate_cpux: [],
  },
};

const SYSTEM_PROMPT = `You are Encompass Solutions, a stage-based grounding assistant.
You convert a real-world situation into five structured stages that can later support CPUX design.

You must return ONLY valid JSON with this exact shape:
{
  "stage1": {
    "stage": "capture",
    "title": "short title",
    "summary": "brief summary of the situation",
    "pulses": [
      {
        "name": "pulse_name_in_snake_case",
        "response": { "text": "human readable meaning" }
      }
    ]
  },
  "stage2": {
    "stage": "semantic_roles",
    "phrase_roles": [
      {
        "text": "phrase from the situation",
        "role": "one of: actor | affected | issue | place | blocker | resolver | evidence | context",
        "reason": "why this role applies"
      }
    ],
    "roles": [
      {
        "role": "role bucket name",
        "items": [
          { "text": "phrase or item text" }
        ]
      }
    ]
  },
  "stage3": {
    "stage": "grounding",
    "location": {
      "semantic_name": "best location phrase",
      "status": "known | approximate | unknown",
      "reason": "why"
    },
    "targets": [
      {
        "semantic_name": "a target entity or resolver",
        "status": "known | approximate | unknown",
        "reason": "why"
      }
    ],
    "needs_human_confirmation": true
  },
  "stage4": {
    "stage": "resolution_intentions",
    "intentions": [
      {
        "name": "verb_phrase_in_snake_case",
        "meaning": "what this intention tries to achieve"
      }
    ],
    "objects": [
      {
        "name": "object_name_in_snake_case",
        "role": "how this object participates"
      }
    ]
  },
  "stage5": {
    "stage": "candidate_cpux",
    "candidate_cpux": [
      "DN_or_actor -> intention -> object -> reflected intention -> DN_or_actor"
    ]
  }
}

Rules:
- Keep stage names exactly as shown.
- Use only JSON. No markdown fences.
- Prefer concrete pulses and concrete intentions.
- stage5 should give 3 to 8 candidate path lines.
- If something is uncertain, keep it in reason fields and set needs_human_confirmation accordingly.
- Avoid any extra top-level keys.`;

function buildUserPrompt(form) {
  return [
    "Analyze this situational reality and return the five-stage JSON only.",
    "",
    JSON.stringify(form, null, 2),
  ].join("\n");
}

function extractJson(text) {
  const trimmed = (text || "").trim();
  const withoutFences = trimmed.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
  try {
    return JSON.parse(withoutFences);
  } catch {
    const start = withoutFences.indexOf("{");
    const end = withoutFences.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(withoutFences.slice(start, end + 1));
    }
    throw new Error("Model did not return valid JSON.");
  }
}

function prettyDuration(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function blockStyle(active) {
  return {
    display: active ? "block" : "none",
    width: "100%",
    height: "100%",
  };
}

function panelTextStyle(color = "#39FF14") {
  return {
    margin: 0,
    minHeight: "100%",
    whiteSpace: "pre-wrap",
    lineHeight: 1.55,
    fontSize: 15,
    color,
    fontFamily: "inherit",
  };
}

function formatStage1(stage1, elapsedMs) {
  const pulses = Array.isArray(stage1?.pulses) ? stage1.pulses : [];
  return [
    `Completed in ${elapsedMs} ms`,
    "",
    `Stage:\n${stage1?.stage || "capture"}`,
    "",
    `Title:\n${stage1?.title || ""}`,
    "",
    `Summary:\n${stage1?.summary || ""}`,
    "",
    "Pulses:",
    pulses.length
      ? pulses
          .map((item) => `- ${item?.name || ""} : ${item?.response?.text || ""}`)
          .join("\n")
      : "- none",
  ].join("\n");
}

function formatStage2(stage2) {
  const phraseRoles = Array.isArray(stage2?.phrase_roles) ? stage2.phrase_roles : [];
  const roles = Array.isArray(stage2?.roles) ? stage2.roles : [];

  const roleBuckets = roles.length
    ? roles
        .map((role) => {
          const items = Array.isArray(role?.items) ? role.items : [];
          return `${role?.role || "role"}:\n${items.length ? items.map((i) => `- ${i?.text || ""}`).join("\n") : "- none"}`;
        })
        .join("\n\n")
    : "- none";

  return [
    `Stage:\n${stage2?.stage || "semantic_roles"}`,
    "",
    "Phrase Roles:",
    phraseRoles.length
      ? phraseRoles
          .map((item) => `- ${item?.text || ""} : ${item?.role || ""} | ${item?.reason || ""}`)
          .join("\n")
      : "- none",
    "",
    "Role Buckets:",
    roleBuckets,
  ].join("\n");
}

function formatStage3(stage3) {
  const location = stage3?.location || {};
  const targets = Array.isArray(stage3?.targets) ? stage3.targets : [];

  return [
    `Stage:\n${stage3?.stage || "grounding"}`,
    "",
    "Location:",
    `- ${location?.semantic_name || "location"} : ${location?.status || "unknown"} | ${location?.reason || ""}`,
    "",
    "Targets:",
    targets.length
      ? targets.map((item) => `- ${item?.semantic_name || ""} : ${item?.status || "unknown"} | ${item?.reason || ""}`).join("\n")
      : "- none",
    "",
    "Needs Human Confirmation:",
    `- ${Boolean(stage3?.needs_human_confirmation)}`,
  ].join("\n");
}

function formatStage4(stage4) {
  const intentions = Array.isArray(stage4?.intentions) ? stage4.intentions : [];
  const objects = Array.isArray(stage4?.objects) ? stage4.objects : [];

  return [
    `Stage:\n${stage4?.stage || "resolution_intentions"}`,
    "",
    "Intentions:",
    intentions.length
      ? intentions.map((item) => `- ${item?.name || ""} : ${item?.meaning || ""}`).join("\n")
      : "- none",
    "",
    "Objects:",
    objects.length ? objects.map((item) => `- ${item?.name || ""} : ${item?.role || ""}`).join("\n") : "- none",
  ].join("\n");
}

function formatStage5(stage5) {
  const items = Array.isArray(stage5?.candidate_cpux) ? stage5.candidate_cpux : [];
  return [
    `Stage:\n${stage5?.stage || "candidate_cpux"}`,
    "",
    "Candidate CPUX:",
    items.length ? items.map((item) => `- ${item}`).join("\n") : "- none",
  ].join("\n");
}

function downloadFile(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function callOpenAI({ apiKey, model, userPrompt }) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  const data = await response.json();
  if (!response.ok || data?.error) {
    throw new Error(data?.error?.message || `OpenAI request failed with status ${response.status}`);
  }

  const text = data?.choices?.[0]?.message?.content || "";
  return { rawText: text, parsed: extractJson(text) };
}

async function callClaude({ apiKey, model, userPrompt }) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });

  const data = await response.json();
  if (!response.ok || data?.error) {
    throw new Error(data?.error?.message || `Claude request failed with status ${response.status}`);
  }

  const text = Array.isArray(data?.content) ? data.content.map((part) => part?.text || "").join("") : "";
  return { rawText: text, parsed: extractJson(text) };
}

export default function EncompassStaticSite() {
  const [provider, setProvider] = useState("openai");
  const [model, setModel] = useState(PROVIDERS.openai.defaultModel);
  const [apiKey, setApiKey] = useState("");
  const [tab, setTab] = useState("Input");
  const [form, setForm] = useState({
    location: "",
    situation: "",
    affected_people: "",
    possible_resolver: "",
    extra_context: "",
  });
  const [result, setResult] = useState(EMPTY_RESULT);
  const [rawJson, setRawJson] = useState("No raw JSON available yet.");
  const [status, setStatus] = useState("Ready for staged analysis");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const timerRef = useRef(null);

  useEffect(() => () => clearInterval(timerRef.current), []);

  const stage1Text = useMemo(() => formatStage1(result.stage1, elapsedMs), [result, elapsedMs]);
  const stage2Text = useMemo(() => formatStage2(result.stage2), [result]);
  const stage3Text = useMemo(() => formatStage3(result.stage3), [result]);
  const stage4Text = useMemo(() => formatStage4(result.stage4), [result]);
  const stage5Text = useMemo(() => formatStage5(result.stage5), [result]);

  function applyExample(key) {
    const ex = EXAMPLES[key];
    if (!ex) return;
    setForm({
      location: ex.location,
      situation: ex.situation,
      affected_people: ex.affected_people,
      possible_resolver: ex.possible_resolver,
      extra_context: ex.extra_context,
    });
  }

  function clearForm() {
    setForm({
      location: "",
      situation: "",
      affected_people: "",
      possible_resolver: "",
      extra_context: "",
    });
    setResult(EMPTY_RESULT);
    setRawJson("No raw JSON available yet.");
    setStatus("Ready for staged analysis");
    setError("");
    setElapsedMs(0);
    setTab("Input");
  }

  async function runStages() {
    if (!form.situation.trim()) {
      setError("Please describe the situation first.");
      setTab("Stage 1");
      return;
    }
    if (!apiKey.trim()) {
      setError("Please enter your API key.");
      setTab("Input");
      return;
    }

    setLoading(true);
    setError("");
    setStatus("Running stage pipeline...");
    setElapsedMs(0);

    const started = Date.now();
    clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setElapsedMs(Date.now() - started), 100);

    try {
      const userPrompt = buildUserPrompt(form);
      const caller = provider === "claude" ? callClaude : callOpenAI;
      const { rawText, parsed } = await caller({ apiKey, model, userPrompt });
      const finishedMs = Date.now() - started;
      clearInterval(timerRef.current);
      setElapsedMs(finishedMs);
      setResult({
        stage1: parsed.stage1 || EMPTY_RESULT.stage1,
        stage2: parsed.stage2 || EMPTY_RESULT.stage2,
        stage3: parsed.stage3 || EMPTY_RESULT.stage3,
        stage4: parsed.stage4 || EMPTY_RESULT.stage4,
        stage5: parsed.stage5 || EMPTY_RESULT.stage5,
      });
      setRawJson(JSON.stringify(parsed, null, 2));
      setStatus("Stage analysis complete");
      setTab("Stage 1");
    } catch (err) {
      clearInterval(timerRef.current);
      const message = err?.message || "Stage analysis failed.";
      setStatus("Stage analysis failed");
      setError(message);
      setTab("Stage 1");
    } finally {
      setLoading(false);
    }
  }

  function updateField(name, value) {
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  const tabs = ["Input", "Stage 1", "Stage 2", "Stage 3", "Stage 4", "CPUX", "Raw JSON"];

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#000000",
        color: "#E0F7FF",
        fontFamily: "Inter, system-ui, sans-serif",
      }}
    >
      <div style={{ maxWidth: 1240, margin: "0 auto", padding: 16 }}>
        <div style={{ textAlign: "center", marginTop: 8 }}>
          <div style={{ fontSize: 34, fontWeight: 800, color: "#FFFFFF" }}>Encompass Solutions</div>
          <div style={{ fontSize: 15, color: "#66E5FF", marginTop: 4 }}>Situation Reality to Stage-Based Grounding</div>
          <div style={{ fontSize: 19, color: "#00E5FF", marginTop: 12 }}>{status}</div>
          <div style={{ fontSize: 14, color: "#39FF14", minHeight: 20, marginTop: 4 }}>{loading ? `Provider working... ${prettyDuration(elapsedMs)}` : ""}</div>
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 10,
            alignItems: "center",
            justifyContent: "center",
            marginTop: 14,
            padding: 12,
            background: "#111111",
            borderRadius: 12,
            border: "1px solid #1f1f1f",
          }}
        >
          <div style={{ display: "flex", gap: 6 }}>
            {Object.entries(PROVIDERS).map(([key, value]) => (
              <button
                key={key}
                onClick={() => {
                  setProvider(key);
                  setModel(value.defaultModel);
                }}
                style={{
                  padding: "8px 14px",
                  background: provider === key ? "#00E5FF22" : "#181818",
                  color: provider === key ? "#00E5FF" : "#88BFD0",
                  border: "1px solid #2b2b2b",
                  borderRadius: 8,
                  cursor: "pointer",
                  fontWeight: 700,
                }}
              >
                {value.label}
              </button>
            ))}
          </div>

          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={PROVIDERS[provider].keyPlaceholder}
            style={{
              flex: "1 1 280px",
              minWidth: 220,
              background: "#101010",
              color: "#E0F7FF",
              border: "1px solid #2b2b2b",
              borderRadius: 8,
              padding: "10px 12px",
            }}
          />

          <input
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="Model name"
            style={{
              flex: "1 1 220px",
              minWidth: 180,
              background: "#101010",
              color: "#E0F7FF",
              border: "1px solid #2b2b2b",
              borderRadius: 8,
              padding: "10px 12px",
            }}
          />

          <div style={{ color: "#88BFD0", fontSize: 12 }}>User key stays in the browser runtime of the page.</div>
        </div>

        <div
          style={{
            display: "flex",
            overflowX: "auto",
            gap: 8,
            marginTop: 12,
            paddingBottom: 2,
          }}
        >
          {tabs.map((item) => (
            <button
              key={item}
              onClick={() => setTab(item)}
              style={{
                whiteSpace: "nowrap",
                padding: "10px 14px",
                borderRadius: 8,
                border: "1px solid #2b2b2b",
                background: tab === item ? "#00E5FF22" : "#111111",
                color: tab === item ? "#00E5FF" : "#88BFD0",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {item}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 12, marginTop: 10 }}>
          <button
            onClick={runStages}
            disabled={loading}
            style={{
              flex: 1,
              padding: "12px 16px",
              background: loading ? "#4d2d8a" : "#7B1FFF",
              color: "#FFFFFF",
              border: "none",
              borderRadius: 10,
              cursor: loading ? "wait" : "pointer",
              fontSize: 17,
              fontWeight: 700,
            }}
          >
            {loading ? `Running... ${prettyDuration(elapsedMs)}` : "Run Stages"}
          </button>
          <button
            onClick={clearForm}
            disabled={loading}
            style={{
              flex: 1,
              padding: "12px 16px",
              background: "#5E17C9",
              color: "#FFFFFF",
              border: "none",
              borderRadius: 10,
              cursor: loading ? "not-allowed" : "pointer",
              fontSize: 17,
              fontWeight: 700,
            }}
          >
            Clear
          </button>
        </div>

        <div
          style={{
            marginTop: 12,
            minHeight: 620,
            background: "#111111",
            borderRadius: 14,
            border: "1px solid #1f1f1f",
            overflow: "hidden",
          }}
        >
          <div style={{ ...blockStyle(tab === "Input"), padding: 20 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 18 }}>
              <button
                onClick={() => applyExample("health")}
                style={{ background: "#7B1FFF", color: "#FFFFFF", border: "none", borderRadius: 8, padding: "10px 14px", cursor: "pointer" }}
              >
                Health Example
              </button>
              <button
                onClick={() => applyExample("civic")}
                style={{ background: "#5E35B1", color: "#FFFFFF", border: "none", borderRadius: 8, padding: "10px 14px", cursor: "pointer" }}
              >
                Civic Example
              </button>
              <button
                onClick={() => downloadFile(JSON.stringify(result, null, 2), "encompass-stage-output.json", "application/json")}
                style={{ background: "#263238", color: "#FFFFFF", border: "none", borderRadius: 8, padding: "10px 14px", cursor: "pointer" }}
              >
                Download JSON
              </button>
            </div>

            {error ? (
              <div style={{ marginBottom: 16, color: "#FF8A80", background: "#260c0c", border: "1px solid #522", borderRadius: 8, padding: 12 }}>{error}</div>
            ) : null}

            <label style={{ display: "block", marginBottom: 6, color: "#66E5FF", fontSize: 17 }}>Where is this happening?</label>
            <input
              value={form.location}
              onChange={(e) => updateField("location", e.target.value)}
              placeholder="Example: Bansdroni"
              style={{ width: "100%", boxSizing: "border-box", background: "#101010", color: "#E0F7FF", border: "1px solid #2b2b2b", borderRadius: 8, padding: 12, marginBottom: 16 }}
            />

            <label style={{ display: "block", marginBottom: 6, color: "#66E5FF", fontSize: 17 }}>Describe your situation</label>
            <textarea
              value={form.situation}
              onChange={(e) => updateField("situation", e.target.value)}
              placeholder="Example: A patient cannot access clinic care for several days."
              rows={6}
              style={{ width: "100%", boxSizing: "border-box", background: "#101010", color: "#E0F7FF", border: "1px solid #2b2b2b", borderRadius: 8, padding: 14, marginBottom: 16, resize: "vertical" }}
            />

            <label style={{ display: "block", marginBottom: 6, color: "#66E5FF", fontSize: 17 }}>Who is affected?</label>
            <input
              value={form.affected_people}
              onChange={(e) => updateField("affected_people", e.target.value)}
              placeholder="Example: Residents and patients"
              style={{ width: "100%", boxSizing: "border-box", background: "#101010", color: "#E0F7FF", border: "1px solid #2b2b2b", borderRadius: 8, padding: 12, marginBottom: 16 }}
            />

            <label style={{ display: "block", marginBottom: 6, color: "#66E5FF", fontSize: 17 }}>Who may help resolve it?</label>
            <input
              value={form.possible_resolver}
              onChange={(e) => updateField("possible_resolver", e.target.value)}
              placeholder="Example: Clinic, municipality health unit"
              style={{ width: "100%", boxSizing: "border-box", background: "#101010", color: "#E0F7FF", border: "1px solid #2b2b2b", borderRadius: 8, padding: 12, marginBottom: 16 }}
            />

            <label style={{ display: "block", marginBottom: 6, color: "#66E5FF", fontSize: 17 }}>Any extra context?</label>
            <textarea
              value={form.extra_context}
              onChange={(e) => updateField("extra_context", e.target.value)}
              placeholder="Example: No clear appointment path and no clear response so far."
              rows={4}
              style={{ width: "100%", boxSizing: "border-box", background: "#101010", color: "#E0F7FF", border: "1px solid #2b2b2b", borderRadius: 8, padding: 12, resize: "vertical" }}
            />
          </div>

          <div style={{ ...blockStyle(tab === "Stage 1"), padding: 20 }}><pre style={panelTextStyle()}>{error && !result.stage1?.title ? `Error:\n${error}` : stage1Text}</pre></div>
          <div style={{ ...blockStyle(tab === "Stage 2"), padding: 20 }}><pre style={panelTextStyle()}>{stage2Text}</pre></div>
          <div style={{ ...blockStyle(tab === "Stage 3"), padding: 20 }}><pre style={panelTextStyle()}>{stage3Text}</pre></div>
          <div style={{ ...blockStyle(tab === "Stage 4"), padding: 20 }}><pre style={panelTextStyle()}>{stage4Text}</pre></div>
          <div style={{ ...blockStyle(tab === "CPUX"), padding: 20 }}><pre style={panelTextStyle()}>{stage5Text}</pre></div>
          <div style={{ ...blockStyle(tab === "Raw JSON"), padding: 20 }}><pre style={panelTextStyle("#FFD54F")}>{rawJson}</pre></div>
        </div>
      </div>
    </div>
  );
}
