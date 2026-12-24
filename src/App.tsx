import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatList, type ListActions } from "./components/ChatList";
import { ChatPanel } from "./components/ChatPanel";
import { Composer } from "./components/Composer";
import { Context } from "./components/Context";
import { Effort } from "./components/Effort";
import { Logo } from "./components/Logo";
import { LogoBackdrop } from "./components/LogoBackdrop";
import { ModelPicker } from "./components/ModelPicker";
import { type Actions, Reply } from "./components/Reply";
import { SettingsPage, type Tab } from "./components/SettingsPage";
import { IS_DESKTOP, Titlebar } from "./components/Titlebar";
import { api, ask, type Attachment, roomFor, type Chat, type ChatLine, HERE, type Call, type Message, type Model, type Overview, type ServerState, type Settings, sound, type Step, type Take } from "./lib/api";
import { isKyanite, offered, ruleFor } from "./lib/tools";
import { Tools } from "./components/Tools";
import { opensGrandly, Startup } from "./components/Startup";
import { dress, reveal } from "./lib/window";

const LAST = "kyanite.model";
const keyOf = (model: { place: string; id: string }) => `${model.place}::${model.id}`;

/** A model that keeps turning to tools without an answer is stopped after this many turns. */
const TURNS = 40;

const blank = (settings?: Settings | null): Chat => {
  const defaults = settings?.defaults;
  return {
  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  title: "New chat",
  created: Date.now(),
  updated: Date.now(),
  messages: [],
  system: defaults?.system ?? "",
  temperature: defaults?.temperature ?? null,
  maxTokens: defaults?.max_tokens ?? null,
  effort: defaults?.effort || "auto",
  sampling: { top_p: null, top_k: null, min_p: null, repeat_penalty: null, seed: null },
  tools: settings?.servers.filter((s) => s.on).map((s) => s.id) ?? [],
  };
};

/** A chat from disk, with whatever has been added to chats since it was saved. */
function whole({ think, ...kept }: Chat & { think?: boolean }): Chat {
  return { ...blank(), ...(think === false ? { effort: "off" } : {}), ...kept };
}

/** One reply out of a message. */
const taken = ({ steps, text, thinking, model, stats, problem, note, stopped }: Take): Take => ({ steps, text, thinking, model, stats, problem, note, stopped });

const SUM_UP =
  "Sum up our conversation so far, so that you could carry on from the summary alone. Keep every fact, decision, name, number and piece of code that may still matter, and what is still open. Write only the summary.";

const asMarkdown = (chat: Chat) =>
  [
    `# ${chat.title}`,
    ...chat.messages.map((m) => {
      const files = (m.files ?? []).map((f) => `*[${f.name}]*`).join(" ");
      const used = (m.steps ?? []).map((s) => [s.text, ...s.calls.map((c) => `*Used ${c.tool || c.name}*`)].filter(Boolean).join("\n\n"));
      return `**${m.role === "user" ? "You" : (m.model?.name ?? "Model")}**\n\n${[files, ...used, m.text].filter(Boolean).join("\n\n")}`;
    }),
  ].join("\n\n---\n\n") + "\n";

/** The first words said, as a name for the chat. */
const nameFor = (text: string, files: Attachment[]) => {
  const line = text.trim().split("\n")[0] || files[0]?.name || "New chat";
  return line.length > 46 ? `${line.slice(0, 46).trimEnd()}…` : line;
};

export default function App() {
  const [reached, setReached] = useState(true);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [offline, setOffline] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(() => localStorage.getItem(LAST));
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [find, setFind] = useState("");
  // A reply keeps being written while another chat is open, so this is every chat opened and not only the one shown.
  const [chats, setChats] = useState<Record<string, Chat>>(() => {
    const first = blank();
    return { [first.id]: first };
  });
  const [openId, setOpenId] = useState(() => Object.keys(chats)[0]);
  const [busy, setBusy] = useState<string | null>(null);
  const [condensing, setCondensing] = useState<string | null>(null);
  const [page, setPage] = useState<"chat" | "settings">("chat");
  const [tab, setTab] = useState<Tab>("chats");
  const [panel, setPanel] = useState(false);
  const [servers, setServers] = useState<Record<string, ServerState>>({});
  const [asking, setAsking] = useState<string | null>(null);
  const [aside, setAside] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(opensGrandly);
  /** What the window needs before it is worth showing has been asked for, and has come or failed. */
  const [got, setGot] = useState({ things: false, lines: false });
  const halt = useRef<AbortController | null>(null);
  const running = useRef<string | null>(null);
  const saving = useRef(0);
  const finder = useRef<HTMLInputElement>(null);
  const latest = useRef(chats);
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  /** Answers to "may it use this tool?", by the use asked about. */
  const answers = useRef(new Map<string, (how: "once" | "always" | "no") => void>());

  const chat = chats[openId];
  const model = models.find((m) => keyOf(m) === picked) ?? null;
  const engine = overview?.engine;
  const stage = engine?.stage;
  const local = !model || model.place === HERE;
  const loaded = !!model && model.place === HERE && stage === "ready" && engine?.model === model.id;
  const info = loaded ? engine!.info : null;

  /** How many tokens the picked model can take. null: nobody has said. */
  const size = !model ? null : loaded ? (info?.context ?? null) : model.place === HERE ? (settings?.tuning[model.id]?.context ?? settings?.context ?? null) : null;

  const tell = (why: unknown) => setProblem(why instanceof Error ? why.message : String(why));
  const words = useRef(find);
  words.current = find;
  const reloadLines = useCallback(() => {
    const asked = words.current;
    // Answers can come back out of order while typing; only the one to the newest words counts.
    return api
      .chats(asked)
      .then((found) => words.current === asked && setLines(found), () => {})
      .finally(() => setGot((now) => (now.lines ? now : { ...now, lines: true })));
  }, []);
  const reloadModels = useCallback(
    () =>
      api
        .models()
        .then((found) => {
          setModels(found.models);
          setOffline(found.offline);
          setPicked((now) => (found.models.some((m) => keyOf(m) === now) ? now : found.models[0] ? keyOf(found.models[0]) : now));
        })
        .catch(() => {}),
    [],
  );

  // Opened without the animation, the window still has to be shown.
  useEffect(() => {
    if (!opening) dress().then(reveal);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as it opens
  }, []);

  const lookNow = useRef<() => Promise<unknown>>(() => Promise.resolve());
  const starting = page === "settings" || Object.values(servers).some((s) => s.stage === "connecting");
  useEffect(() => {
    let gone = false;
    const look = () =>
      api
        .overview()
        .then((now) => !gone && (setOverview(now), setReached(true)))
        .catch(() => !gone && setReached(false));
    lookNow.current = look;
    look();
    const timer = setInterval(look, stage === "loading" || busy || starting ? 700 : 2500);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [stage, busy, starting]);
  useEffect(() => {
    if (!reached) return;
    const kept = api.settings().then((kept) => {
      setSettings(kept);
      // The chat already open when the window came up has had no chance to start as you like yours.
      setChats((now) => {
        const next = Object.fromEntries(Object.entries(now).map(([id, c]) => [id, c.messages.length || c.system ? c : { ...blank(kept), id }]));
        latest.current = next;
        return next;
      });
    }, () => {});
    // The ones here at once; the ones elsewhere when those places have answered, or have not.
    const here = api.modelsHere().then((found) => setModels((now) => (now.length ? now : found.models)), () => {});
    Promise.all([kept, here]).then(() => setGot((now) => ({ ...now, things: true })));
    reloadModels();
  }, [reached, reloadModels]);
  useEffect(() => {
    if (!reached) return;
    const timer = setTimeout(reloadLines, find ? 180 : 0);
    return () => clearTimeout(timer);
  }, [reached, find, reloadLines]);
  useEffect(() => {
    if (picked) localStorage.setItem(LAST, picked);
  }, [picked]);

  // Its servers are started when a chat is opened, so they are up by the time something is said.
  const wanted = chat.tools.filter((id) => settings?.servers.some((s) => s.id === id)).join(" ");
  useEffect(() => {
    if (wanted) api.toolsReady(wanted.split(" ")).then(setServers, () => {});
  }, [wanted]);
  const news = overview?.tools;
  useEffect(() => {
    if (news !== undefined) api.tools().then(setServers, () => {});
  }, [news]);

  const put = useCallback((id: string, with_: (chat: Chat) => Chat) => {
    // Kept up at once and not only when drawn, so what is saved is never a step behind.
    const next = with_(latest.current[id]);
    latest.current = { ...latest.current, [id]: next };
    setChats(latest.current);
    return next;
  }, []);
  const show = (next: Chat) => {
    latest.current = { ...latest.current, [next.id]: next };
    setChats(latest.current);
    setOpenId(next.id);
    setPage("chat");
  };
  const save = useCallback((chat: Chat) => api.saveChat(chat).then(reloadLines).catch(tell), [reloadLines]);
  const fetchChat = (id: string) => (latest.current[id] ? Promise.resolve(latest.current[id]) : api.chat(id).then(whole));

  const changeSettings = (part: Partial<Settings>) => {
    const now = latestSettings.current;
    if (!now) return Promise.resolve("The settings have not been read yet.");
    return api.saveSettings({ ...now, ...part }).then(
      (kept) => {
        latestSettings.current = kept;
        setSettings(kept);
        if (part.model_folders || part.places) reloadModels();
        return null;
      },
      (why: Error) => why.message,
    );
  };

  const newChat = () => {
    setPage("chat");
    if (chat.messages.length || page === "settings") show(chat.messages.length ? blank(settings) : { ...blank(settings), id: chat.id });
  };

  const amend = (id: string, change: (c: Chat) => Chat) =>
    fetchChat(id)
      .then((c) => {
        if (!latest.current[id]) latest.current = { ...latest.current, [id]: c };
        return save(put(id, change));
      })
      .catch(tell);
  const listActions: ListActions = {
    open: (id) => fetchChat(id).then(show).catch(tell),
    rename: (id, title) => amend(id, (c) => ({ ...c, title })),
    pin: (id, pinned) => amend(id, (c) => ({ ...c, pinned })),
    export: (id) => {
      fetchChat(id)
        .then((c) => api.export(`${c.title.replace(/[\\/:*?"<>|…]/g, "").trim() || "chat"}.md`, asMarkdown(c)))
        .catch(tell);
    },
    remove: (id) => {
      if (running.current === id) halt.current?.abort("removed");
      window.clearTimeout(saving.current);
      api
        .removeChat(id)
        .then(() => {
          reloadLines();
          if (id === openId) show(blank(settings));
        })
        .catch(tell);
    },
  };

  /** Has the picked model answer the chat as it stands. `takes` are the replies it already gave to the same thing. */
  const answer = async (id: string, takes: Take[] = []) => {
    if (!model || running.current) return;
    const stop = new AbortController();
    halt.current = stop;
    running.current = id;
    setBusy(id);
    const asked = latest.current[id];
    const by = { place: model.place, id: model.id, name: model.name };
    put(id, (c) => ({ ...c, updated: Date.now(), messages: [...c.messages, { role: "assistant", text: "", model: by, ...(takes.length ? { takes: [...takes, { text: "" }], at: takes.length } : {}) }] }));
    const report = (event: string, more: Record<string, unknown> = {}) =>
      (told.current = told.current.then(() => api.tellKyanite({ hook_event_name: event, session_id: id, model: model.name, ...(asked.effort === "auto" ? {} : { effort: asked.effort }), ...more })).then((said) => said.context, () => null));
    let used = 0;
    const alter = (change: (m: Message) => Message) => put(id, (c) => ({ ...c, messages: c.messages.map((m, n) => (n === c.messages.length - 1 ? change(m) : m)) }));
    // What arrives is gathered and drawn a few times a second: a fast model writes far quicker than a page should redraw.
    let waiting: Partial<Take> = {};
    let timer = 0;
    const flush = () => {
      window.clearTimeout(timer);
      timer = 0;
      const now = waiting;
      waiting = {};
      alter((m) => ({ ...m, ...now }));
    };
    try {
      const on = (change: Partial<Take>) => {
        waiting = { ...waiting, ...change };
        timer ||= window.setTimeout(flush, 45);
      };
      const has = asked.tools.filter((t) => latestSettings.current?.servers.some((s) => s.id === t));
      const states = has.length ? await api.toolsReady(has, 30) : {};
      stop.signal.throwIfAborted();
      setServers((now) => ({ ...now, ...states }));
      // Kyanite being closed is nothing to mention: its tools are there when it is.
      const lost = has.filter((t) => states[t]?.stage !== "ready").map((t) => latestSettings.current!.servers.find((s) => s.id === t)!).filter((s) => states[s.id] || !isKyanite(s)).map((s) => s.name);
      if (lost.length) on({ note: `Asked without the tools of ${lost.join(" and ")}, which could not be reached. Settings says why.` });
      const tools = offered(asked, latestSettings.current?.servers ?? [], states);
      // It only has something to say to a model that can look things up there.
      const listens = tools.some((t) => isKyanite(t.server) && t.tool.name === "brain_brief");
      const yours = asked.messages.at(-1)!;
      const context = await report("UserPromptSubmit", { prompt: yours.text || `Sent ${(yours.files ?? []).map((f) => f.name).join(", ")}`, ...(listens ? {} : { no_context: true }) });
      stop.signal.throwIfAborted();
      if (context) put(id, (c) => ({ ...c, messages: c.messages.map((m, n) => (n === c.messages.length - 2 ? { ...m, kyanite: context.slice(0, roomFor(size)) } : m)) }));
      let written = 0;
      for (let turn = 1; ; turn++) {
        const before = written;
        const wishes = await ask(latest.current[id], model, stop.signal, (reply) => {
          if (reply.stats) written = before + reply.stats.tokens;
          on(reply.stats ? { ...reply, stats: { ...reply.stats, tokens: written } } : reply);
        }, { named: (name) => (writingId.current = name), tools, size });
        flush();
        if (!wishes.length) break;
        const calls = wishes.map((wish): Call => {
          const tool = tools.find((t) => t.name === wish.name);
          return { ...wish, tool: tool?.tool.name ?? "", server: tool?.server.name ?? "", state: "waiting" };
        });
        // What was written so far becomes a step, and the reply goes on after it.
        alter((m) => ({ ...m, steps: [...(m.steps ?? []), { text: m.text, thinking: m.thinking, calls }], text: "", thinking: undefined }));
        for (const { id: callId } of calls) await use(callId);
        save(latest.current[id]);
        if (turn === TURNS) {
          on({ note: `It used tools ${TURNS} times in a row without finishing, so it was stopped here. Say "go on" to let it.` });
          break;
        }
      }

      async function use(callId: string) {
        const setCall = (change: Partial<Call>) => alter((m) => ({ ...m, steps: m.steps?.map((s: Step) => ({ ...s, calls: s.calls.map((c) => (c.id === callId ? { ...c, ...change } : c)) })) }));
        const call = latest.current[id].messages.at(-1)!.steps!.at(-1)!.calls.find((c) => c.id === callId)!;
        const it = tools.find((t) => t.name === call.name);
        if (!it) return setCall({ state: "failed", result: `There is no tool called ${call.name}. The tools are: ${tools.map((t) => t.name).join(", ") || "none"}.` });
        if (!sound(call.args)) return setCall({ state: "failed", result: "What the tool was given is not a JSON object. Write it again." });
        // As it stands now: "always" may have been said a moment ago.
        const server = latestSettings.current?.servers.find((s) => s.id === it.server.id) ?? it.server;
        if (ruleFor(server, it.tool) !== "allow") {
          setCall({ state: "asking" });
          setAsking(id);
          const how = await new Promise<"once" | "always" | "no">((done, stopped) => {
            answers.current.set(callId, done);
            stop.signal.addEventListener("abort", () => stopped(stop.signal.reason), { once: true });
          }).finally(() => {
            answers.current.delete(callId);
            setAsking(null);
          });
          if (how === "no") return setCall({ state: "refused" });
          if (how === "always") {
            const why = await changeSettings({ servers: (latestSettings.current?.servers ?? []).map((s) => (s.id === server.id ? { ...s, rules: { ...s.rules, [it.tool.name]: "allow" } } : s)) });
            if (why) tell(why);
          }
        }
        setCall({ state: "running" });
        used++;
        const given = JSON.parse(call.args || "{}");
        const what = { tool_name: `mcp__${isKyanite(it.server) ? "kyanite" : it.server.name.replace(/[^\w-]+/g, "_")}__${it.tool.name}`, tool_input: given };
        report("PreToolUse", what);
        const said = await api.callTool(it.server.id, it.tool.name, given, stop.signal);
        const [, kind, data] = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(said.images[0] ?? "") ?? [];
        if (said.failed) report("PostToolUseFailure", { ...what, error: said.text });
        else report("PostToolUse", { ...what, ...(data ? { tool_response: { media_type: kind, data } } : {}) });
        setCall({ state: said.failed ? "failed" : "done", result: said.text, ...(said.images.length ? { images: said.images } : {}) });
      }
    } catch (why) {
      waiting = { ...waiting, reading: undefined, ...(stop.signal.aborted ? { stopped: true } : { problem: why instanceof Error ? why.message : String(why) }) };
    }
    flush();
    // Tools it did not get to.
    alter((m) => (m.steps ? { ...m, steps: m.steps.map((s) => ({ ...s, calls: s.calls.map((c) => (["waiting", "asking", "running"].includes(c.state) ? { ...c, state: "stopped" as const } : c)) })) } : m));
    alter((m) => (m.takes ? { ...m, takes: m.takes.map((t, n) => (n === m.at ? taken(m) : t)) } : m));
    const end = latest.current[id].messages.at(-1)!;
    const last = end.problem ? `It stopped with a problem: ${end.problem}` : end.text || (end.stopped ? "Stopped before it answered." : "");
    if (stop.signal.reason !== "removed") report("Stop", { last_assistant_message: last, tools_used: used });
    running.current = null;
    setBusy(null);
    // A chat deleted while it was being answered stays deleted.
    if (stop.signal.reason !== "removed") save(latest.current[id]);
  };
  const writingId = useRef("");
  /** What Kyanite is told goes one after the other, in the order it happened. */
  const told = useRef<Promise<string | null>>(Promise.resolve(null));

  const send = (text: string, files: Attachment[]) => {
    const id = openId;
    save(
      put(id, (c) => ({
        ...c,
        title: c.messages.length ? c.title : nameFor(text, files),
        updated: Date.now(),
        messages: [...c.messages, { role: "user", text, ...(files.length ? { files } : {}) }],
      })),
    );
    answer(id);
  };

  const condense = async () => {
    if (!model || running.current) return;
    const id = openId;
    const asked = latest.current[id];
    // The last exchange stays word for word.
    const upTo = asked.messages.length - 2;
    const stop = new AbortController();
    halt.current = stop;
    running.current = id;
    setCondensing(id);
    let summary = "";
    try {
      const before = { ...asked, messages: [...asked.messages.slice(0, upTo), { role: "user" as const, text: SUM_UP }], effort: "off", maxTokens: 1500 };
      await ask(before, model, stop.signal, (reply) => (summary = reply.text ?? summary), { size });
      if (!summary.trim()) throw new Error("The model gave no summary, so nothing was changed.");
      save(put(id, (c) => ({ ...c, condensed: { upTo, summary: summary.trim() } })));
    } catch (why) {
      if (!stop.signal.aborted) tell(why);
    }
    running.current = null;
    setCondensing(null);
  };

  // The newest of each is used without the messages being redrawn whenever one of them changes.
  const deeds = useRef<Actions>(null!);
  deeds.current = {
    edit: (n, text) => {
      const now = latest.current[openId];
      const message = { ...now.messages[n], text };
      if (n >= now.messages.length - 2) {
        put(openId, (c) => ({ ...c, messages: [...c.messages.slice(0, n), message] }));
        answer(openId);
      } else {
        // Later messages would be lost, so the change is made in a copy.
        const next = { ...copy(now, n), messages: [...now.messages.slice(0, n), message] };
        show(next);
        answer(next.id);
      }
    },
    again: () => {
      const last = latest.current[openId].messages.at(-1)!;
      const takes = last.takes ?? [taken(last)];
      put(openId, (c) => ({ ...c, messages: c.messages.slice(0, -1) }));
      // A try that came to nothing is not worth keeping.
      answer(openId, takes.filter((t) => t.text || t.steps));
    },
    show: (n, at) => save(put(openId, (c) => ({ ...c, messages: c.messages.map((m, i) => (i === n && m.takes ? { ...m, ...m.takes[at], at } : m)) }))),
    branch: (n) => {
      const next = copy(latest.current[openId], n + 1);
      show(next);
      save(next);
    },
    allow: (callId, how) => answers.current.get(callId)?.(how),
    answerNow: () => api.answerNow(writingId.current).then(({ done }) => !done && tell("This model cannot be hurried."), tell),
  };
  const act = useMemo<Actions>(
    () => ({
      edit: (n, text) => deeds.current.edit(n, text),
      again: () => deeds.current.again(),
      show: (n, at) => deeds.current.show(n, at),
      branch: (n) => deeds.current.branch(n),
      allow: (...what) => deeds.current.allow(...what),
      answerNow: () => deeds.current.answerNow(),
    }),
    [],
  );

  const toSettings = (where?: Tab) => {
    if (where) setTab(where);
    setPanel(false);
    setPage("settings");
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const with_ = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    const does: Record<string, () => void> = {
      n: newChat,
      b: () => setAside((now) => !now),
      k: () => {
        setAside(true);
        setTimeout(() => finder.current?.focus());
      },
      ",": () => (page === "settings" ? setPage("chat") : toSettings()),
    };
    const deed = with_ && does[e.key.toLowerCase()];
    if (deed) {
      e.preventDefault();
      deed();
    } else if (e.key === "Escape" && page === "chat" && !panel && !(e.target as HTMLElement).closest?.("input, .is-editing")) halt.current?.abort();
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  // Follows the reply down as it is written, unless the page was scrolled up to read.
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    following.current = true;
  }, [openId, chat.messages.length, page]);
  useEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [chat, page]);

  const empty = chat.messages.length === 0;
  const last = chat.messages.at(-1);
  const tools = useMemo(() => offered(chat, settings?.servers ?? [], servers), [chat, settings, servers]);
  const free = !busy && !condensing && !!model;
  return (
    <>
      {opening && (
        <Startup
          ready={reached && got.things && got.lines}
          waitingFor={reached ? "Still reading your chats and models." : "Still waiting for the app's own server to start."}
          onDone={() => setOpening(false)}
        />
      )}
      <div className="shell">
        {IS_DESKTOP && <Titlebar />}
        <div className={`app${aside ? "" : " is-wide"}`}>
          {aside && (
            <nav className="sidebar">
              <div className="brand">
                <Logo />
                Kyanite Core
              </div>
              <button className="button new-chat" onClick={newChat}>
                + New chat
              </button>
              <input ref={finder} className="find" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFind("")} placeholder="Search chats" aria-label="Search chats" />
              <ChatList lines={lines} openId={page === "chat" ? openId : null} busy={busy} asking={asking} find={find} act={listActions} />
              <div className="sidebar-foot">
                <button className={`foot-button${page === "settings" ? " is-on" : ""}`} onClick={() => (page === "settings" ? setPage("chat") : toSettings())}>
                  <i>⚙</i> Settings
                </button>
              </div>
            </nav>
          )}
          <main className="main">
            <div className={empty && page === "chat" ? "" : "is-behind"}>
              <LogoBackdrop />
            </div>
            <header className="main-header">
              <button className="icon" onClick={() => setAside(!aside)} aria-label={aside ? "Hide the chat list" : "Show the chat list"}>
                ☰
              </button>
              {page === "settings" ? (
                <h1>Settings</h1>
              ) : (
                <ModelPicker models={models} offline={offline} picked={model} engine={engine ?? null} onPick={(m) => setPicked(keyOf(m))} onRefresh={reloadModels} onLook={() => lookNow.current()} onError={tell} />
              )}
              <i />
              {page === "settings" ? (
                <button className="button" onClick={() => setPage("chat")}>
                  Back to the chat
                </button>
              ) : (
                <button className={`button${panel ? " is-on" : ""}`} onClick={() => setPanel(!panel)}>
                  Chat settings
                </button>
              )}
            </header>
            {!reached && <p className="banner">Waiting for the app's own engine room to answer.</p>}
            {problem && (
              <p className="banner is-bad">
                {problem}
                <button onClick={() => setProblem(null)}>Dismiss</button>
              </p>
            )}
            {page === "settings" ? (
              <SettingsPage settings={settings} models={models} servers={servers} overview={overview} tab={tab} onTab={setTab} onChange={changeSettings} onClose={() => setPage("chat")} />
            ) : (
              <>
                <div
                  className="messages"
                  ref={scroller}
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
                  }}
                >
                  {empty ? (
                    <div className="hello">
                      <h1>{model ? "Ready when you are" : "No models yet"}</h1>
                      <p>
                        {!model
                          ? "Add the folder your .gguf model files are in, and they will show up in the list above."
                          : model.place === HERE
                            ? `${model.name} runs on this PC. Nothing you say leaves it.`
                            : `${model.name} runs on ${model.placeLabel}.`}
                      </p>
                      {!model && (
                        <button className="button is-primary" onClick={() => toSettings("models")}>
                          Add a model folder
                        </button>
                      )}
                      {overview && !overview.installed && <p className="banner is-bad">The llama.cpp engine was not found, so models on this PC cannot start.</p>}
                    </div>
                  ) : (
                    <div className="column">
                      {chat.messages.map((message, n) => {
                        const writing = n === chat.messages.length - 1 && busy === chat.id && message.role === "assistant";
                        return [
                          chat.condensed?.upTo === n && (
                            <details key="condensed" className="condensed">
                              <summary>Everything above is remembered as a summary</summary>
                              <p>{chat.condensed.summary}</p>
                              {free && <button onClick={() => save(put(chat.id, (c) => ({ ...c, condensed: undefined })))}>Remember it word for word again</button>}
                            </details>
                          ),
                          <Reply
                            key={`${chat.id} ${n}`}
                            message={message}
                            n={n}
                            last={n >= chat.messages.length - (message.role === "user" ? 2 : 1)}
                            free={free}
                            writing={writing}
                            loading={writing && stage === "loading"}
                            act={act}
                          />,
                        ];
                      })}
                    </div>
                  )}
                </div>
                <Composer
                  key={chat.id}
                  chatId={chat.id}
                  ready={!!model && reached}
                  sees={info ? info.sees : (model?.vision ?? null)}
                  hears={info ? info.hears : model?.vision === false ? false : null}
                  busy={busy === chat.id || condensing === chat.id}
                  elsewhere={condensing ? "Condensing the chat" : busy && busy !== chat.id ? (asking ? "Another chat is waiting for your OK" : "Another chat is being answered") : null}
                  prompts={settings?.prompts ?? []}
                  onPrompts={() => toSettings("prompts")}
                  onSend={send}
                  onStop={() => halt.current?.abort()}
                  controls={
                    <>
                      <Effort effort={chat.effort} info={info} local={local} onPick={(effort) => changeChat({ effort })} />
                      <Tools on={chat.tools} servers={settings?.servers ?? []} states={servers} info={info} onChange={(tools) => changeChat({ tools })} onSettings={() => toSettings("tools")} />
                    </>
                  }
                  meter={
                    <Context
                      chat={chat}
                      tools={tools}
                      model={model?.place === HERE ? model.id : null}
                      ready={loaded}
                      size={size}
                      writing={busy === chat.id ? (last?.stats?.tokens ?? 0) : null}
                      condensing={!!condensing}
                      onCondense={condense}
                    />
                  }
                />
                {panel && <ChatPanel chat={chat} local={local} onClose={() => setPanel(false)} onChange={changeChat} />}
              </>
            )}
          </main>
        </div>
      </div>
    </>
  );

  function changeChat(change: Partial<Chat>) {
    const id = openId;
    put(id, (c) => ({ ...c, ...change }));
    // Once you pause, not on every key. A chat with nothing in it yet is saved with its first message.
    window.clearTimeout(saving.current);
    saving.current = window.setTimeout(() => latest.current[id].messages.length && running.current !== id && save(latest.current[id]), 500);
  }
}

/** A new chat with the first `n` messages of another. */
function copy(from: Chat, n: number): Chat {
  const { id, created, updated } = blank();
  return { ...from, id, created, updated, pinned: false, messages: from.messages.slice(0, n), condensed: from.condensed && from.condensed.upTo <= n ? from.condensed : undefined };
}
