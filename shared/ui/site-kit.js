// Site-layer helpers shared by both sites' site.js (built to js/site-kit.js).
// Everything here sits on top of the runtime's public hooks (the trace bus, the engine's
// consent hook, the registered site actions and the chat's DOM). The vendored runtime in
// runtime/ is not changed.

const HAIKU = /^claude-haiku/;
const RULE_BASED = /^atn-deterministic-v1$/;
const FALLBACK = /^atn-deterministic-v1-fallback$/;
// A hop the router decided in code in live mode (no model call): see server/router/deterministic.mjs.
const CODE_ROUTE = /^atn-code-route-v1$/;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) node.append(child);
  return node;
}

/**
 * Says truthfully which model answers on the site's own router.
 *
 * The runtime's badge only knows "mock" or "real LLM (<id>)". This site's router can serve
 * Claude Haiku, a rule-based model with no LLM, or (when the provider fails) a rule-based
 * fallback for a single step. The label follows what the router actually returned.
 * A visitor's own key (BYOK) keeps the runtime's label.
 */
export class ModelBadge {
  static LABELS = {
    haiku: { text: "● Claude Haiku · live LLM", cls: "real" },
    haikuCode: { text: "● Claude Haiku · live LLM + code-routed steps", cls: "real" },
    haikuPending: { text: "Claude Haiku configured · verified on first reply", cls: "pending" },
    ruleBased: { text: "● rule-based demo model (no LLM, no key)", cls: "mock" },
    fallback: { text: "● rule-based fallback · Claude Haiku did not answer", cls: "error" },
  };

  static IN_USE_RULE_BASED = "In use: rule-based demo model (atn-deterministic-v1) · no LLM, no key needed";

  static FALLBACK_NOTICE = "Claude Haiku did not answer this step (provider error or call cap), so this site's rule-based fallback answered it instead. That step was not written by an LLM.";

  /**
   * :param engine: The booted runtime engine.
   * :param trace: The runtime's trace bus.
   * :param root: The assistant's root element (#agent-app).
   * :param onFallback: Called with the notice text each time a fallback answers.
   */
  static watch({ engine, trace, root, onFallback }) {
    const state = { serving: "", last: "", fallbacks: 0, noticeTurn: null, codeSteps: 0, llmSteps: 0 };
    ModelBadge.state = state;
    const siteRouter = () => !!(engine.publisherFundedLLM || engine.mockLLM);
    const pick = () => {
      if (FALLBACK.test(state.last)) return ModelBadge.LABELS.fallback;
      if (HAIKU.test(state.last)) return state.codeSteps ? ModelBadge.LABELS.haikuCode : ModelBadge.LABELS.haiku;
      if (RULE_BASED.test(state.last)) return ModelBadge.LABELS.ruleBased;
      if (RULE_BASED.test(state.serving) || engine.mockLLM) return ModelBadge.LABELS.ruleBased;
      if (HAIKU.test(state.serving)) return ModelBadge.LABELS.haikuPending;
      return null;
    };
    const fix = () => {
      if (!siteRouter()) return;
      const label = pick();
      const badge = root.querySelector(".ns-llmbadge");
      // The runtime's own error states stay as they are.
      if (badge && label && !/LLM ERROR|ROUTING ERROR|API key required/.test(badge.textContent) && badge.textContent !== label.text) {
        badge.textContent = label.text;
        badge.className = `ns-llmbadge ${label.cls}`;
        badge.dataset.atnModel = state.last || state.serving || "";
        badge.title = label === ModelBadge.LABELS.haikuCode ? `In this turn ${state.llmSteps} step(s) were answered by ${state.last} and ${state.codeSteps} routing step(s) by code with no model call (an internal agent's single tool call, the write-up of its result, an unchanged relay). The site pays; no visitor key is used.`
          : label === ModelBadge.LABELS.haiku ? `Verified response from ${state.last} through this site's router. The site pays; no visitor key is used.`
          : label === ModelBadge.LABELS.fallback ? ModelBadge.FALLBACK_NOTICE
          : label === ModelBadge.LABELS.ruleBased ? "This site's router answers with fixed rules over tool results. No LLM is called. Add your own key in AI model settings for a real LLM."
          : "This site's router is configured for claude-haiku-5-5. The first reply confirms it.";
      }
      const inUse = root.querySelector("#ns-in-use");
      if (inUse && label === ModelBadge.LABELS.ruleBased && /demo mock|paid for by this site/.test(inUse.textContent)) {
        inUse.textContent = ModelBadge.IN_USE_RULE_BASED;
      }
    };
    new MutationObserver(fix).observe(root, { subtree: true, childList: true, characterData: true });
    trace.addEventListener("event", (event) => {
      const ev = event.detail;
      if (ev.kind === "run" && ev.phase === "start") { state.noticeTurn = null; state.codeSteps = 0; state.llmSteps = 0; }
      if (ev.kind !== "model_call" || ev.phase !== "end" || !ev.respModel || !siteRouter()) return;
      // A code-routed hop is counted and disclosed, but it does not change which model the
      // badge names: the runtime would otherwise label it "real LLM (atn-code-route-v1)".
      if (CODE_ROUTE.test(ev.respModel)) {
        state.codeSteps += 1;
        queueMicrotask(fix);
        setTimeout(fix, 0);
        return;
      }
      state.llmSteps += 1;
      state.last = ev.respModel;
      if (FALLBACK.test(ev.respModel)) {
        state.fallbacks += 1;
        // One visible notice per turn, however many steps fell back.
        if (!state.noticeTurn) {
          state.noticeTurn = true;
          ChatCard.notice(root, "LLM fallback", ModelBadge.FALLBACK_NOTICE);
          onFallback?.(ModelBadge.FALLBACK_NOTICE);
        }
      }
      // The runtime writes its own badge text right after this event.
      queueMicrotask(fix);
      setTimeout(fix, 0);
    });
    fix();
    const router = engine.top?.llm?.baseUrl;
    const ask = engine.top?.manifest?.llm_router?.base_url;
    if (!siteRouter() || !(router || ask)) return state;
    fetch(`${String(ask || router).replace(/\/$/, "")}/models`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => { state.serving = String(body?.serving || ""); fix(); })
      .catch(() => { /* Keep the runtime's label when the router cannot be asked. */ });
    return state;
  }

  /** One sentence for the page's status line. */
  static statusText(engine) {
    if (engine.mockLLM) return "Assistant connected to this page. A rule-based demo model answers here (no LLM, no key). Add your own key in AI model settings for a real LLM.";
    if (engine.publisherFundedLLM) return "Assistant connected to this page. Claude Haiku answers and the site pays for the model calls; you can switch to your own key in AI model settings.";
    return "Assistant connected to this page with your own key.";
  }
}

/**
 * Cards the site adds to the chat: a confirmation before a write, a result summary and notices.
 */
export class ChatCard {
  static msgs(root = document) {
    return root.querySelector("#ns-msgs") || document.querySelector("#ns-msgs");
  }

  static add(card, root) {
    const msgs = ChatCard.msgs(root);
    if (!msgs) return false;
    msgs.append(card);
    msgs.scrollTop = msgs.scrollHeight;
    return true;
  }

  static notice(root, title, text) {
    const card = el("div", { class: "ns-msg bot atn-card atn-notice", role: "status" }, [
      el("strong", { text: `⚠ ${title}` }), el("span", { text: ` ${text}` }),
    ]);
    ChatCard.add(card, root);
    return card;
  }

  /**
   * A short result card built from code, not from the model's words.
   *
   * :param info: tone ("ok" or "bad"), title, lines (strings) and an optional link {href, text}.
   */
  static result(info) {
    const card = el("div", { class: `ns-msg bot atn-card atn-result is-${info.tone}`, role: "status" }, [
      el("div", { class: "atn-card-title", text: info.title }),
      ...info.lines.map((line) => el("div", { class: "atn-card-line", text: line })),
    ]);
    if (info.link) card.append(el("a", { class: "atn-card-link", href: info.link.href, text: info.link.text }));
    ChatCard.add(card);
    return card;
  }

  /**
   * Ask the visitor to confirm a change before the page makes it.
   *
   * The card waits in the chat. No answer within waitMs counts as a decline, so the action
   * returns before the runtime's own action timeout and nothing is left half done.
   *
   * :param info: title, sentence, rows ([label, value]), confirm and decline button labels.
   * :return: True only when the visitor pressed the confirm button.
   */
  static confirm(info, { waitMs = 150000 } = {}) {
    return new Promise((resolve) => {
      const actions = el("div", { class: "atn-card-actions" });
      const yes = el("button", { type: "button", "data-d": "confirm", text: info.confirm });
      const no = el("button", { type: "button", "data-d": "decline", class: "ghost", text: info.decline });
      actions.append(yes, no);
      const title = el("div", { class: "atn-card-title", text: info.title, tabindex: "-1" });
      const card = el("div", { class: "ns-msg bot atn-card atn-confirm", role: "group", "aria-label": info.title }, [
        title,
        el("div", { class: "atn-card-line", text: info.sentence }),
        el("dl", { class: "atn-card-rows" }, info.rows.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: String(v) })])),
        actions,
      ]);
      if (!ChatCard.add(card)) {
        // No chat on the page: fall back to the browser's own dialog.
        resolve(window.confirm(`${info.title}\n\n${info.sentence}`));
        return;
      }
      let timer = null;
      const finish = (ok, label) => {
        clearTimeout(timer);
        actions.replaceWith(el("div", { class: `atn-card-done ${ok ? "is-ok" : "is-bad"}`, text: label }));
        resolve(ok);
      };
      yes.addEventListener("click", () => finish(true, "✓ Confirmed"), { once: true });
      no.addEventListener("click", () => finish(false, "✕ Declined · nothing changed"), { once: true });
      timer = setTimeout(() => finish(false, "✕ No answer · nothing changed"), waitMs);
      // Focus the title, which Enter cannot activate, so a stray Enter confirms nothing.
      if (!document.activeElement || document.activeElement === document.body || document.activeElement.closest("#agent-app")) title.focus();
    });
  }
}

/**
 * Folds every table in an assistant message into a closed "details" view, so a reply reads
 * as a short summary first. Works for any model's Markdown tables.
 */
export class ChatFold {
  static watch(root) {
    const fold = () => {
      for (const table of root.querySelectorAll("#ns-msgs .ns-msg.bot table")) {
        if (table.closest(".atn-fold")) continue;
        const rows = Math.max(0, table.querySelectorAll("tr").length - 1);
        const head = (table.querySelector("th")?.textContent || "table").trim();
        const details = el("details", { class: "atn-fold" }, [
          el("summary", { text: `Details: ${head.toLowerCase()} (${rows} ${rows === 1 ? "row" : "rows"})` }),
        ]);
        table.replaceWith(details);
        details.append(el("div", { class: "atn-fold-body" }, [table]));
      }
    };
    new MutationObserver(fold).observe(root, { subtree: true, childList: true });
    fold();
  }
}

/**
 * "Try these" chips above the chat: each one types its prompt into the runtime's input and
 * sends it, so a visitor never has to guess what the rule-based demo model understands. The
 * "Use your own key" chip opens the runtime's AI model settings at the key field (BYOK).
 * The buttons are plain HTML in the page (they show before the runtime loads); this wires them.
 */
export class TryChips {
  static watch(root, chips) {
    if (!chips) return;
    chips.addEventListener("click", (ev) => {
      const b = ev.target.closest("button");
      if (!b || !chips.contains(b)) return;
      if (b.hasAttribute("data-byok")) {
        const settings = root.querySelector(".ns-settings");
        if (settings) settings.open = true;
        settings?.scrollIntoView({ block: "center", behavior: "smooth" });
        root.querySelector("#ns-key")?.focus({ preventScroll: true });
        return;
      }
      const input = root.querySelector("#ns-input");
      const send = [...root.querySelectorAll(".ns-inputbar button")].find((x) => x.textContent.trim() === "Send");
      if (!input || !send || input.disabled || send.disabled) return;
      input.value = b.dataset.try;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      send.click();
    });
  }
}

/**
 * The runtime's "Agents working for you" panel calls every site's own front agent
 * "your concierge", a word from its hospitality examples. Show this site's own role instead.
 */
export class RoleLabel {
  static watch(root, role) {
    const fix = () => {
      for (const node of root.querySelectorAll(".ns-arole, .ns-mrole")) {
        if (node.textContent.includes("your concierge")) node.textContent = node.textContent.replace("your concierge", role);
      }
    };
    new MutationObserver(fix).observe(root, { subtree: true, childList: true, characterData: true });
    fix();
  }
}

/**
 * Turns the runtime's guard events into plain lines for the page's trust log, so a stopped
 * cycle, an exhausted budget, a refused origin or a rejected peer network is visible.
 */
export class GuardLog {
  static describe(ev) {
    if (ev.phase === "note" && ev.kind === "composition_skip") {
      return ["cycle", `Cycle prevented: ${ev.origin} was not offered a call to ${ev.target} (${ev.reason}).`];
    }
    if (ev.phase === "note" && ev.kind === "composition_limit") {
      return ["budget", `Budget stop: ${ev.target || ev.agent || "call"} skipped, ${ev.reason}.`];
    }
    if (ev.phase === "end" && ev.status === "error" && ev.kind === "remote_fetch") {
      return ["refused", `Peer network refused: ${ev.error}`];
    }
    if (ev.phase === "end" && ev.status === "error" && ev.kind === "tool" && /allowed_peers/.test(ev.error || "")) {
      return ["refused", `Origin denied: ${ev.error}`];
    }
    if (ev.phase === "end" && ev.kind === "tool" && /already in this request's call chain/.test(ev.resultPreview || "")) {
      return ["cycle", `Cycle stopped: ${ev.resultPreview}`];
    }
    return null;
  }

  static watch(trace, note) {
    trace.addEventListener("event", (event) => {
      const line = GuardLog.describe(event.detail);
      if (line) note(line[0], line[1]);
    });
  }
}

/**
 * Spec section 6 guard drills. Each drill runs a small published drill network through a
 * second, unmodified runtime engine and reports what the runtime's own trace recorded.
 * The drill network is driven by the rule-based model in every mode, so a drill costs nothing
 * and is repeatable; the stopping is done by the runtime, not by this file.
 */
export class GuardDrills {
  static DRILLS = {
    invalid: {
      title: "Invalid network",
      does: "Loads a peer network whose agent references a tool that does not exist.",
      expect: /failed validation/,
    },
    cycle: {
      title: "Composition cycle",
      does: "Loads a peer network whose only tool is the network that called it.",
      expect: /already in this request's call chain|already visited in this request|cycle/i,
    },
    budget: {
      title: "Over budget",
      does: "Calls the same peer network twice in one query (the limit is one call per peer per query).",
      expect: /already consulted for this query|limit of \d+|deadline/,
    },
    origin: {
      title: "Denied origin",
      does: "Calls a network on an origin that is not in allowed_peers.",
      expect: /not in .*allowed_peers/,
    },
  };

  /**
   * Run one drill.
   *
   * :param kind: A key of DRILLS.
   * :param drillBase: URL of the folder that holds the drill manifest on this origin.
   * :return: {kind, title, stopped, message, facts, answer}.
   */
  static async run(kind, drillBase) {
    const drill = GuardDrills.DRILLS[kind];
    const [{ Engine }, { TraceBus }] = await Promise.all([import("../runtime/engine.js"), import("../runtime/trace.js")]);
    const trace = new TraceBus();
    const engine = new Engine({ originUrl: drillBase, trace, sandboxWorkerUrl: new URL("../runtime/sandbox-worker.js", import.meta.url).href });
    const contacted = [];
    // Pressing the drill button is the visitor's approval for this one scripted contact.
    engine.onConsent = async (info) => { contacted.push(info.peerOrigin); return "allow"; };
    let answer = "";
    let failure = "";
    try { answer = await engine.run(`drill:${kind}`); } catch (error) { failure = String(error?.message || error); }
    const events = trace.events;
    const ended = (k) => events.filter((e) => e.kind === k && e.phase === "end");
    const notes = (k) => events.filter((e) => e.kind === k && e.phase === "note");
    const candidates = [
      ...ended("remote_fetch").filter((e) => e.status === "error").map((e) => e.error),
      ...notes("composition_limit").map((e) => `Skipped ${e.target || e.agent}: ${e.reason}`),
      ...notes("composition_skip").map((e) => `${e.target}: ${e.reason}`),
      ...ended("tool").map((e) => e.error || e.resultPreview || ""),
      failure,
    ].filter(Boolean);
    const message = candidates.find((text) => drill.expect.test(text)) || "";
    const peerModelCalls = ended("model_call").filter((e) => e.origin && e.origin !== new URL(drillBase).host).length;
    return {
      kind,
      title: drill.title,
      stopped: !!message,
      message: message || failure || answer || "The runtime reported nothing.",
      answer,
      facts: [
        ["Origins the drill was allowed to contact", contacted.length ? [...new Set(contacted)].join(", ") : "none"],
        ["Peer fetches opened", String(events.filter((e) => e.kind === "remote_fetch" && e.phase === "start").length)],
        ["Model calls made for the peer network", String(peerModelCalls)],
      ],
    };
  }

  /**
   * Wire the drill buttons in a panel. Each button has data-drill="<kind>" and the panel has
   * an element with data-drill-out where results are listed.
   */
  static mount(panel, { drillBase, note }) {
    const out = panel.querySelector("[data-drill-out]");
    for (const button of panel.querySelectorAll("button[data-drill]")) {
      button.addEventListener("click", async () => {
        const kind = button.dataset.drill;
        button.disabled = true;
        const row = el("article", { class: "drill-result is-running", "data-drill-result": kind }, [el("p", { class: "muted small", text: `Running the ${GuardDrills.DRILLS[kind].title.toLowerCase()} drill…` })]);
        out.querySelector(`[data-drill-result="${kind}"]`)?.remove();
        out.prepend(row);
        let result;
        try {
          result = await GuardDrills.run(kind, drillBase);
        } catch (error) {
          result = { kind, title: GuardDrills.DRILLS[kind].title, stopped: false, message: `The drill could not run: ${error?.message || error}`, facts: [] };
        }
        row.className = `drill-result ${result.stopped ? "is-stopped" : "is-open"}`;
        row.replaceChildren(
          el("header", {}, [
            el("strong", { text: result.title }),
            el("span", { class: `pill ${result.stopped ? "pill-bad" : "pill-idle"}`, text: result.stopped ? "Stopped by the runtime" : "Not stopped" }),
          ]),
          el("p", { class: "small muted", text: GuardDrills.DRILLS[kind].does }),
          el("p", { class: "drill-error mono small", role: "alert", text: result.message }),
          el("dl", { class: "facts" }, result.facts.map(([k, v]) => el("div", {}, [el("dt", { text: k }), el("dd", { text: v })]))),
        );
        note?.(result.stopped ? "stopped" : "error", `${result.title} drill: ${result.message}`);
        button.disabled = false;
      });
    }
  }
}
