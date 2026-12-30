import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EngineBanner, EngineSetup } from "./components/EngineSetup";
import { ChatList, type ListActions } from "./components/ChatList";
import { ChatPanel } from "./components/ChatPanel";
import { Composer, drafts } from "./components/Composer";
import { CodeBar } from "./components/CodeBar";
import { Context } from "./components/Context";
import { Effort } from "./components/Effort";
import { Logo } from "./components/Logo";
import { LogoBackdrop } from "./components/LogoBackdrop";
import { ModelPicker } from "./components/ModelPicker";
import { type Actions, Reply } from "./components/Reply";
import { SettingsNav, SettingsPage, type Tab } from "./components/SettingsPage";
import { IS_DESKTOP, Titlebar } from "./components/Titlebar";
import { RawModel } from "./components/RawModel";
import { api, ask, type Attachment, type Given, lighter, type Lora, type Preset, roomFor, type Chat, type ChatLine, HERE, type Call, callId, type Message, type Model, type Overview, type ServerState, type Settings, type Shelf, type Skill, sound, type Step, type Take, usable, type Wish } from "./lib/api";
import { condense, full, GO_ON, joined, upTo } from "./lib/condense";
import { useFollow } from "./lib/follow";
import { Condensed, Condensing } from "./components/Condensed";
import { alterCall, asMarkdown, blank, copy, nameFor, presetOf, taken, takesOf, whole } from "./lib/chats";
import { asOffered, isPrism, offered, type Offered, ruleFor } from "./lib/tools";
import { bringForward, chatWindows, onNews, popOut, POPPED, type Queued, tellWindows, windowOf } from "./lib/windows";
import { changesFiles, fileKey, forPrism, mustAsk, SKILLS, skillNamed, WORK } from "./lib/work";
import { Folder } from "./components/Folder";
import { Presets } from "./components/Presets";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Dialog } from "./components/Dialog";
import { active } from "./lib/hub";
import { Explore } from "./components/Explore";
import { FirstSetup } from "./components/FirstSetup";
import { UpdateBanner } from "./components/Updates";
import { Tools } from "./components/Tools";
import { opensGrandly, Startup } from "./components/Startup";
import { followUpdate, giveWay } from "./lib/leaving";
import { dress, reveal } from "./lib/window";

const LAST = "kyanite.model";
/** Set once Kyanite was set up, or that was skipped. */
const SET_UP = "kyanite.set-up";
/** Why a reply was stopped: you had something to say that could not wait. */
const INSTEAD = "instead";
/** Kept once you know that the app can go on without its window. */
const TOLD = "kyanite.told-tray";
const keyOf = (model: { place: string; id: string }) => `${model.place}::${model.id}`;

export default function App() {
  const [reached, setReached] = useState(true);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [offline, setOffline] = useState<string[]>([]);
  const [loras, setLoras] = useState<Lora[]>([]);
  const [shelves, setShelves] = useState<Shelf[]>([]);
  const [picked, setPicked] = useState<string | null>(() => localStorage.getItem(LAST));
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [find, setFind] = useState("");
  // A reply keeps being written while another chat is open, so this is every chat opened and not only the one shown.
  const [chats, setChats] = useState<Record<string, Chat>>(() => {
    const first = { ...blank(), ...(POPPED ? { id: POPPED } : {}) };
    return { [first.id]: first };
  });
  const [openId, setOpenId] = useState(() => Object.keys(chats)[0]);
  const [busy, setBusy] = useState<string | null>(null);
  const [condensing, setCondensing] = useState<string | null>(null);
  /** How much of that chat was read, in percent. null while the summary is written. */
  const [share, setShare] = useState<number | null>(null);
  /** By chat: what was said while it was busy. */
  const [queue, setQueue] = useState<Record<string, Queued[]>>({});
  /** A chat that is done, and has more waiting. */
  const [due, setDue] = useState<string | null>(null);
  const [page, setPage] = useState<"chat" | "settings">("chat");
  const [tab, setTab] = useState<Tab>("chats");
  const [panel, setPanel] = useState(false);
  const [servers, setServers] = useState<Record<string, ServerState>>({});
  const [asking, setAsking] = useState<string | null>(null);
  const [aside, setAside] = useState(!POPPED);
  /** The chats that are open in windows of their own. */
  const [out, setOut] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(() => !POPPED && opensGrandly());
  /** What the window needs before it is worth showing has been asked for, and has come or failed. */
  const [got, setGot] = useState({ things: false, lines: false });
  const halt = useRef<AbortController | null>(null);
  const running = useRef<string | null>(null);
  /** A change to a chat that is still to be saved, once you pause. */
  const saving = useRef<{ id: string; timer: number } | null>(null);
  const moving = useRef(new Set<string>());
  const finder = useRef<HTMLInputElement>(null);
  const latest = useRef(chats);
  const queued = useRef(queue);
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  /** Answers to "may it use this tool?", by the use asked about. */
  const answers = useRef(new Map<string, (how: "once" | "always" | "no") => void>());
  /** The last save, for a window that is closing to wait for. */
  const saved = useRef<Promise<unknown>>(Promise.resolve());

  const chat = chats[openId];
  const model = models.find((m) => keyOf(m) === picked) ?? null;
  const engine = overview?.engine;
  const stage = engine?.stage;
  /** Picked, and one that can answer. */
  const able = !!model && !model.raw;
  const local = !model || model.place === HERE;
  const loaded = !!model && model.place === HERE && stage === "ready" && engine?.model === model.id;
  const info = loaded ? engine!.info : null;
  /** The skills that can be used, yours before others of the same name. */
  const skills = useMemo(() => {
    const names = new Set<string>();
    const all = shelves.filter((s) => s.on).flatMap((s) => s.skills);
    return all.filter((s) => !settings?.skills.off.includes(s.id) && !names.has(s.name.toLowerCase()) && names.add(s.name.toLowerCase()));
  }, [shelves, settings?.skills.off]);
  const free = useRef<Skill[]>([]);
  free.current = settings?.skills.auto ? skills : [];

  /** How many tokens the picked model can take. null: nobody has said. */
  const size = !model || model.raw ? null : loaded ? (info?.context ?? null) : model.place === HERE ? (settings?.tuning[model.id]?.context ?? settings?.context ?? null) : null;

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
          setLoras(found.loras);
          setPicked((now) => {
            const other = usable(found.models)[0];
            return found.models.some((m) => keyOf(m) === now) || !other ? now : keyOf(other);
          });
        })
        .catch(() => {}),
    [],
  );

  const reloadSkills = useCallback(() => api.skills().then(setShelves, () => {}), []);

  // Opened without the animation, the window still has to be shown.
  useEffect(() => {
    if (!opening && !POPPED) dress().then(reveal);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as it opens
  }, []);

  const fetching = !!overview?.setup.kind || !!overview?.downloads.some(active) || (!!overview && overview.update.stage !== "idle");
  const lookNow = useRef<() => Promise<unknown>>(() => Promise.resolve());
  const starting = page !== "chat" || Object.values(servers).some((s) => s.stage === "connecting");
  useEffect(() => {
    let gone = false;
    const look = () =>
      api
        .overview()
        .then((now) => !gone && (setOverview(now), setReached(true)))
        .catch(() => !gone && setReached(false));
    lookNow.current = look;
    look();
    const timer = setInterval(look, stage === "loading" || busy || starting || fetching ? 700 : 2500);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [stage, busy, starting, fetching]);
  useEffect(() => {
    if (!reached) return;
    const kept = api.settings().then((kept) => {
      setSettings(kept);
      // The chat already open when the window came up has had no chance to start as you like yours.
      setChats((now) => {
        const next = Object.fromEntries(Object.entries(now).map(([id, c]) => [id, c.messages.length || c.system || c.work ? c : { ...blank(kept), id }]));
        latest.current = next;
        return next;
      });
    }, () => {});
    // The ones here at once; the ones elsewhere when those places have answered, or have not.
    const here = api.modelsHere().then((found) => setModels((now) => (now.length ? now : found.models)), () => {});
    Promise.all([kept, here]).then(() => setGot((now) => ({ ...now, things: true })));
    reloadModels();
    reloadSkills();
  }, [reached, reloadModels, reloadSkills]);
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
  const save = useCallback(
    (chat: Chat) =>
      (saved.current = api
        .saveChat(chat)
        .then(() => (tellWindows({ type: "lines" }), reloadLines()))
        .catch(tell)),
    [reloadLines],
  );
  /** Saves now what was waiting for a pause. */
  const settle = () => {
    const at = saving.current;
    saving.current = null;
    if (!at) return;
    window.clearTimeout(at.timer);
    const it = latest.current[at.id];
    if (it?.messages.length && running.current !== at.id) void save(it);
  };
  const fetchChat = (id: string) => (latest.current[id] ? Promise.resolve(latest.current[id]) : api.chat(id).then(whole));
  const alterQueue = (id: string, change: (now: Queued[]) => Queued[]) => {
    const { [id]: now = [], ...rest } = queued.current;
    const next = change(now);
    queued.current = next.length ? { ...rest, [id]: next } : rest;
    setQueue(queued.current);
  };
  /** Puts what waits in a chat back in its text box, for when the chat goes to another window. */
  const unqueue = (id: string) => {
    const all = [...(queued.current[id] ?? []), ...(drafts.has(id) ? [drafts.get(id)!] : [])];
    if (queued.current[id]) drafts.set(id, { text: all.map((d) => d.text).filter(Boolean).join("\n\n"), files: all.flatMap((d) => d.files), skills: all.flatMap((d) => d.skills).filter((s, n, of) => of.findIndex((o) => o.id === s.id) === n) });
    alterQueue(id, () => []);
  };
  const letGo = (id: string) => {
    alterQueue(id, () => []);
    const { [id]: _, ...rest } = latest.current;
    latest.current = rest;
    setChats(rest);
  };

  const changeSettings = (part: Partial<Settings>) => {
    const now = latestSettings.current;
    if (!now) return Promise.resolve("The settings have not been read yet.");
    return api.saveSettings(part).then(
      (kept) => {
        tellWindows({ type: "settings", settings: kept });
        latestSettings.current = kept;
        setSettings(kept);
        if (part.model_folders || part.places) reloadModels();
        if (part.skills) reloadSkills();
        return null;
      },
      (why: Error) => why.message,
    );
  };

  const newChat = () => {
    if (POPPED) return;
    setPage("chat");
    // What was half typed in one nothing has been said in stays.
    show(chat.messages.length ? blank(settings) : { ...blank(settings), id: chat.id });
  };

  const amend = async (id: string, change: Partial<Chat>) => {
    // Its own window has the newest of it, and keeps it.
    if (out.includes(id)) return tellWindows({ type: "amend", id, change });
    try {
      await save(latest.current[id] ? put(id, (c) => ({ ...c, ...change })) : { ...whole(await api.chat(id)), ...change });
    } catch (why) {
      tell(why);
    }
  };
  const remove = async (id: string) => {
    if (running.current === id) halt.current?.abort("removed");
    settle();
    await saved.current;
    try {
      if (out.includes(id)) await (await chatWindows()).find((w) => w.id === id)?.window.destroy();
      await api.removeChat(id);
      reloadLines();
      if (id === openId) show(blank(settings));
      letGo(id);
    } catch (why) {
      tell(why);
    }
  };
  /** Moves a chat to a window of its own. */
  const toWindow = async (id: string) => {
    if (running.current === id) return tell("Wait for the reply, or stop it, and then move the chat to its own window.");
    // Twice in a row would leave it open in two places.
    if (moving.current.has(id) || out.includes(id)) return;
    moving.current.add(id);
    try {
      const given = await fetchChat(id);
      if (id === openId) show(blank(settings));
      settle();
      if (given.messages.length) await save(given);
      unqueue(id);
      handing.current.set(id, latest.current[id] ?? given);
      watchWindow(id, popOut(id, given.title));
    } catch (why) {
      tell(why);
    }
    setTimeout(() => moving.current.delete(id), 1000);
  };
  const handing = useRef(new Map<string, Chat>());
  const watchWindow = (id: string, opened: Awaited<ReturnType<typeof chatWindows>>[number]["window"]) => {
    setOut((now) => [...now.filter((o) => o !== id), id]);
    opened.once("tauri://destroyed", () => {
      setOut((now) => now.filter((o) => o !== id));
      reloadLines();
    });
    opened.once("tauri://error", async (e) => {
      if ((await chatWindows()).some((w) => w.id === id)) return;
      setOut((now) => now.filter((o) => o !== id));
      tell(`The window could not be opened: ${e.payload}`);
    });
  };
  const listActions: ListActions = {
    open: (id) => (out.includes(id) ? void bringForward(windowOf(id)) : fetchChat(id).then(show).catch(tell)),
    rename: (id, title) => amend(id, { title, unnamed: false }),
    pin: (id, pinned) => amend(id, { pinned }),
    archive: (id, archived) =>
      amend(id, { archived }).then(() => {
        if (archived && id === openId) show(blank(settings));
      }),
    popOut: IS_DESKTOP ? (id) => void toWindow(id) : undefined,
    export: (id) => {
      fetchChat(id)
        .then((c) => api.save(`${c.title.replace(/[\\/:*?"<>|…]/g, "").trim() || "chat"}.md`, { text: asMarkdown(c) }))
        .catch(tell);
    },
    remove,
  };

  // What the other windows have to say.
  const hear = useRef<Parameters<typeof onNews>[0]>(() => {});
  hear.current = (news) => {
    if (news.type === "lines") void reloadLines();
    else if (news.type === "settings") {
      latestSettings.current = news.settings;
      setSettings(news.settings);
      void reloadSkills();
    } else if (POPPED) {
      if (news.type === "take" && news.id === POPPED) {
        if (news.draft) drafts.set(POPPED, news.draft);
        if (news.picked) setPicked(news.picked);
        take(news.chat);
      } else if (news.type === "amend" && news.id === POPPED) {
        const next = put(POPPED, (c) => ({ ...c, ...news.change }));
        if (running.current !== POPPED) void save(next);
      }
    } else if (news.type === "want") {
      const given = handing.current.get(news.id);
      if (!given) return;
      tellWindows({ type: "take", id: news.id, chat: given, draft: drafts.get(news.id), picked });
      handing.current.delete(news.id);
      drafts.delete(news.id);
      letGo(news.id);
    } else if (news.type === "back") {
      const { chat: given, draft } = news;
      const typed = !!(draft?.text.trim() || draft?.files.length);
      if (draft) drafts.set(given.id, draft);
      if (given.messages.length) return;
      // Nothing was said in it yet, so it is nowhere but here.
      if (!typed && !given.system && !given.work) return;
      const mine = drafts.get(openId);
      if (page === "chat" && !chat.messages.length && !mine?.text.trim() && !mine?.files.length) show(given);
      else void save({ ...given, title: typed ? nameFor(draft!.text, draft!.files) : given.title, unnamed: true });
    } else if (news.type === "busy") {
      busyOut.current = { ...busyOut.current, [news.id]: news.on };
    } else if (news.type === "show-settings") {
      toSettings(news.tab);
      void bringForward("main");
    } else if (news.type === "show-chat") {
      void bringForward("main");
      api.chat(news.id).then((found) => {
        show(whole(found));
        if (news.answer) void answer(news.id);
      }, tell);
    }
  };
  /** A window of a chat's own has got it. */
  const [has, setHas] = useState(!POPPED);
  const arrived = useRef(false);
  const take = (given: Chat) => {
    arrived.current = true;
    latest.current = { [given.id]: given };
    setChats(latest.current);
    setHas(true);
  };
  useEffect(() => {
    const stop = onNews((news) => hear.current(news));
    if (POPPED) {
      tellWindows({ type: "want", id: POPPED });
      // Loaded again, or opened when the main window no longer has it: then it is on disk.
      const late = setTimeout(() => !arrived.current && api.chat(POPPED!).then((found) => take(whole(found)), () => setHas(true)), 700);
      return () => (stop(), clearTimeout(late));
    }
    chatWindows().then((all) => all.forEach(({ id, window }) => watchWindow(id, window)));
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);
  /** The last thing a window does. */
  const leave = useRef(() => {});
  leave.current = () => {
    settle();
    const it = POPPED && latest.current[POPPED];
    if (it && has) unqueue(it.id);
    if (it && has) tellWindows({ type: "back", id: it.id, chat: it, draft: drafts.get(it.id) });
  };
  const writing = !!busy || !!condensing || !!due;
  const bringing = !!overview?.setup.kind || !!overview?.downloads.some(active) || overview?.update.stage === "fetching";
  /** By chat: whether its own window is writing a reply. */
  const busyOut = useRef<Record<string, boolean>>({});
  /** Closed by hand, the window may be put away instead. */
  const [asked, setAsked] = useState<"busy" | "first" | null>(null);
  const quitting = useRef(false);
  const quit = () => {
    quitting.current = true;
    void getCurrentWindow().close();
  };
  const goAway = () => {
    localStorage.setItem(TOLD, "yes");
    setAsked(null);
    // Hidden like this the page does not know it is, and would go on drawing for nobody.
    document.documentElement.classList.add("away");
    void invoke("away").catch((why) => {
      document.documentElement.classList.remove("away");
      tell(why);
    });
  };
  /** What closing for good would cut off. */
  const inTheWay = useRef<() => Promise<boolean>>(async () => false);
  inTheWay.current = async () => bringing || writing || (await chatWindows()).some(({ id }) => busyOut.current[id]);
  const keeps = useRef(false);
  keeps.current = !!settings?.keep_running;
  useEffect(() => {
    if (IS_DESKTOP && !POPPED && settings) void invoke("keep", { on: settings.keep_running });
  }, [settings?.keep_running]);
  useEffect(() => {
    if (POPPED) tellWindows({ type: "busy", id: POPPED, on: writing });
  }, [writing]);
  useEffect(() => {
    if (!IS_DESKTOP || POPPED) return;
    const told = [listen("quit", quit), listen("back", () => document.documentElement.classList.remove("away"))];
    return () => told.forEach((t) => void t.then((stop) => stop()));
  }, []);
  // Closed in the middle of a reply, what was written of it is kept.
  useEffect(() => {
    if (!IS_DESKTOP) return;
    const closing = getCurrentWindow().onCloseRequested(async (event) => {
      if (!POPPED && !quitting.current) {
        const cut = await inTheWay.current();
        const first = keeps.current && !localStorage.getItem(TOLD);
        if (cut || first) {
          event.preventDefault();
          setAsked(cut ? "busy" : "first");
          // Closed from the taskbar it may not be in sight.
          return void bringForward("main");
        }
        if (keeps.current) {
          event.preventDefault();
          return goAway();
        }
      }
      const id = running.current;
      halt.current?.abort();
      const nap = (ms: number) => new Promise((done) => setTimeout(done, ms));
      // Chats in windows of their own end with this one, and have replies to keep too.
      const others = POPPED ? [] : await chatWindows();
      for (const { window } of others) window.close().catch(() => {});
      for (let n = 0; n < 60 && (running.current || (others.length && (await chatWindows()).length)); n++) await nap(50);
      leave.current();
      await Promise.race([Promise.all([saved.current, told.current]), nap(id ? 1500 : 400)]);
      // A moment for the news to get across.
      if (POPPED) await nap(60);
    });
    return () => void closing.then((stop) => stop());
  }, []);
  // An update goes in as the app closes, so this closes it like you would, once nothing is being written.
  const updating = overview?.update.stage === "ready" && !writing;
  useEffect(() => {
    if (updating && IS_DESKTOP && !POPPED) void giveWay().finally(quit);
  }, [updating]);
  // The animation is made ready while the update is fetched.
  const updateStage = overview?.update.stage;
  useEffect(() => {
    if (IS_DESKTOP && !POPPED) followUpdate(updateStage);
  }, [updateStage, overview?.update.problem]);
  const shown = chat?.title;
  useEffect(() => {
    if (POPPED && IS_DESKTOP && shown) getCurrentWindow().setTitle(shown).catch(() => {});
  }, [shown]);

  /** Has the picked model answer the chat as it stands. `takes` are the replies it already gave to the same thing. */
  const answer = async (id: string, takes: Take[] = []) => {
    if (!model || model.raw || running.current) return;
    const stop = new AbortController();
    halt.current = stop;
    running.current = id;
    setBusy(id);
    const asked = latest.current[id];
    const by = { place: model.place, id: model.id, name: model.name };
    put(id, (c) => ({ ...c, updated: Date.now(), messages: [...c.messages, { role: "assistant", text: "", model: by, ...(takes.length ? { takes: [...takes, { text: "" }], at: takes.length } : {}) }] }));
    const report = (event: string, more: Record<string, unknown> = {}) =>
      (told.current = told.current.then(() => api.tellPrism({ hook_event_name: event, session_id: id, model: model.name, ...(asked.work ? { cwd: asked.work.folder } : {}), ...(asked.effort === "auto" ? {} : { effort: asked.effort }), ...more })).then((said) => said.context, () => null));
    let used = 0;
    let whole = false;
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
      // Prism being closed is nothing to mention: its tools are there when it is.
      const lost = has.filter((t) => states[t]?.stage !== "ready").map((t) => latestSettings.current!.servers.find((s) => s.id === t)!).filter((s) => states[s.id] || !isPrism(s)).map((s) => s.name);
      if (lost.length) on({ note: `Asked without the tools of ${lost.join(" and ")}, which could not be reached. Settings says why.` });
      if (asked.work) {
        // As the folder is now: its notes and files may have changed since the last message.
        const about = await api.aboutFolder(asked.work.folder);
        put(id, (c) => (c.work ? { ...c, work: { ...c.work, ...about } } : c));
      }
      const tools = offered(asked, latestSettings.current?.servers ?? [], states, free.current);
      const heading = tools.length ? JSON.stringify(asOffered(tools)).length / 3.4 : 0;
      const most = latestSettings.current?.work.turns ?? 60;
      // It only has something to say to a model that can look things up there.
      const listens = tools.some((t) => isPrism(t.server) && t.tool.name === "brain_brief");
      const yours = asked.messages.at(-1)!;
      const context = await report("UserPromptSubmit", { prompt: yours.text || `Sent ${(yours.files ?? []).map((f) => f.name).join(", ")}`, ...(listens ? {} : { no_context: true }) });
      stop.signal.throwIfAborted();
      if (context) put(id, (c) => ({ ...c, messages: c.messages.map((m, n) => (n === c.messages.length - 2 ? { ...m, kyanite: context.slice(0, roomFor(size)) } : m)) }));
      let written = 0;
      const itself = size !== null && model.place === HERE && latestSettings.current?.condense !== false;
      let gaveUp = false;
      /** Condenses what can be. Says whether there is more room now. */
      const makeRoom = async () => {
        const now = latest.current[id];
        const end = itself && !gaveUp ? upTo(now, size!) : null;
        if (end === null) return false;
        try {
          await sumUp(id, end, stop.signal);
          return true;
        } catch (why) {
          if (stop.signal.aborted) throw why;
          // It may do without yet, and is not asked for a summary again with every step.
          gaveUp = true;
          return false;
        }
      };
      for (let turn = 1; ; turn++) {
        const room = lighter(latest.current[id], size, heading);
        if (room !== latest.current[id]) put(id, () => room);
        while (itself && !gaveUp && (await full(latest.current[id], model, size!, tools)) && (await makeRoom()));
        stop.signal.throwIfAborted();
        // What it wrote before there was no more room, when it goes on after that.
        let begun = "";
        let wishes: Wish[] = [];
        for (;;) {
          const before = written;
          let cut: "memory" | "limit" | undefined;
          let more = "";
          const now = latest.current[id];
          const asked: Chat = begun ? { ...now, effort: "off", messages: [...now.messages, { role: "user", text: GO_ON }] } : now;
          try {
            wishes = await ask(asked, model, stop.signal, (reply) => {
              if (reply.stats) written = before + reply.stats.tokens;
              on({
                ...reply,
                ...(begun && reply.thinking !== undefined ? { thinking: latest.current[id].messages.at(-1)?.thinking } : {}),
                ...(begun && reply.text !== undefined ? { text: joined(begun, (more = reply.text), false) } : {}),
                ...(reply.stats ? { stats: { ...reply.stats, tokens: written } } : {}),
              });
            }, { named: (name) => (writingId.current = name), tools, size, cut: (at) => (cut = at) });
          } catch (why) {
            // Refused for being too long, which the count did not foresee.
            if (stop.signal.aborted || !/exceed.*context|context.*exceed/i.test(String(why)) || !(await makeRoom())) throw why;
            continue;
          }
          if (begun) on({ text: joined(begun, more, true) });
          flush();
          if (!cut) break;
          // A tool it was still asking for is not whole, and is asked for again.
          if (wishes.some((w) => !sound(w.args))) wishes = [];
          if (wishes.length) break;
          if (cut === "memory" && (await makeRoom())) {
            // From the last whole word, so that the two parts meet. A reply with a set shape is written anew.
            const said = asked.format ? "" : (latest.current[id].messages.at(-1)?.text ?? "");
            begun = said.replace(/\S+$/, "") || said;
            alter((m) => ({ ...m, text: begun, ...(begun ? {} : { thinking: undefined }) }));
            continue;
          }
          on({
            note:
              cut === "limit"
                ? now.maxTokens !== null
                  ? "It reached the longest reply set in Chat settings."
                  : "It was cut off: at the most the model can remember, or at the longest reply allowed there."
                : itself
                  ? "The model's memory is full, and there was nothing left to condense. More Chat memory in Settings gives it more room."
                  : 'The model\'s memory is full. Condense the chat to make room, then say "go on".',
          });
          flush();
          break;
        }
        if (!wishes.length) break;
        const calls = wishes.map((wish): Call => {
          const tool = tools.find((t) => t.name === wish.name);
          // An id of our own: some places number them anew each time, and a change is undone by its id.
          return { ...wish, id: callId(), tool: tool?.tool.name ?? "", server: tool?.server.name ?? "", state: "waiting" };
        });
        // What was written so far becomes a step, and the reply goes on after it.
        alter((m) => ({ ...m, steps: [...(m.steps ?? []), { text: m.text, thinking: m.thinking, calls }], text: "", thinking: undefined }));
        for (const { id: callId } of calls) await use(callId);
        save(latest.current[id]);
        if (turn >= most) {
          on({ note: `It used tools ${turn} times in a row without finishing, so it was stopped here. Say "go on" to let it.` });
          break;
        }
        const added = (queued.current[id] ?? []).filter((q) => q.now);
        if (added.length) {
          alterQueue(id, (now) => now.filter((q) => !added.includes(q)));
          const said = await Promise.all(added.map((q) => asMessage(q.text, q.files, q.skills)));
          alter((m) => ({ ...m, steps: m.steps!.map((s, n, all) => (n === all.length - 1 ? { ...s, said } : s)) }));
          save(latest.current[id]);
        }
      }
      whole = true;

      async function use(callId: string) {
        const setCall = (change: Partial<Call>) => alter((m) => ({ ...m, steps: m.steps?.map((s: Step) => ({ ...s, calls: s.calls.map((c) => (c.id === callId ? { ...c, ...change } : c)) })) }));
        const call = latest.current[id].messages.at(-1)!.steps!.at(-1)!.calls.find((c) => c.id === callId)!;
        const it = tools.find((t) => t.name === call.name);
        if (!it) return setCall({ state: "failed", result: `There is no tool called ${call.name}. The tools are: ${tools.map((t) => t.name).join(", ") || "none"}.` });
        if (!sound(call.args)) return setCall({ state: "failed", result: "What the tool was given is not a JSON object. Write it again." });
        // As it stands now: "always" may have been said a moment ago.
        const server = latestSettings.current?.servers.find((s) => s.id === it.server.id) ?? it.server;
        const given = JSON.parse(call.args || "{}");
        const ours = it.server.id === WORK.id;
        const ask = ours ? await mustAsk(latest.current[id].work, it.tool.name, given) : ruleFor(server, it.tool) !== "allow";
        if (ask) {
          const touchy = ask === "touchy";
          setCall({ state: "asking", touchy });
          setAsking(id);
          const how = await new Promise<"once" | "always" | "no">((done, stopped) => {
            answers.current.set(callId, done);
            stop.signal.addEventListener("abort", () => stopped(stop.signal.reason), { once: true });
          }).finally(() => {
            answers.current.delete(callId);
            setAsking(null);
          });
          if (how === "no") return setCall({ state: "refused" });
          if (how === "always" && ours) {
            put(id, (c) => (c.work ? { ...c, work: changesFiles(it.tool.name) && !touchy ? { ...c.work, mode: "edits" } : { ...c.work, allowed: [...c.work.allowed, touchy ? fileKey(given) : String(given.command)] } } : c));
          } else if (how === "always") {
            const why = await changeSettings({ servers: (latestSettings.current?.servers ?? []).map((s) => (s.id === server.id ? { ...s, rules: { ...s.rules, [it.tool.name]: "allow" } } : s)) });
            if (why) tell(why);
          }
        }
        setCall({ state: "running" });
        used++;
        const work = latest.current[id].work;
        const what = (work && forPrism(it, given, work.folder)) ?? { tool_name: `mcp__${isPrism(it.server) ? "kyanite" : it.server.name.replace(/[^\w-]+/g, "_")}__${it.tool.name}`, tool_input: given };
        report("PreToolUse", what);
        const said = await (ours && work
          ? api.work({ chat: id, call: callId, folder: work.folder, tool: it.tool.name, args: given, room: roomFor(size) }, stop.signal)
          : it.server.id === SKILLS.id
            ? useSkill(it, given, latest.current[id])
            : api.callTool(it.server.id, it.tool.name, given, stop.signal).then((s) => ({ ...s, files: undefined, partial: undefined })));
        const [, kind, data] = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(said.images[0] ?? "") ?? [];
        if (said.failed) report("PostToolUseFailure", { ...what, error: said.text });
        else report("PostToolUse", { ...what, ...(data ? { tool_response: { media_type: kind, data } } : {}) });
        setCall({ state: said.failed ? "failed" : "done", result: said.text, ...(said.images.length ? { images: said.images } : {}), ...(said.files ? { files: said.files } : {}), ...(said.partial ? { partial: true } : {}) });
      }
    } catch (why) {
      waiting = { ...waiting, reading: undefined, ...(stop.signal.aborted ? { stopped: true } : { problem: why instanceof Error ? why.message : String(why) }) };
    }
    // Deleted while it was being answered.
    if (!latest.current[id]) {
      window.clearTimeout(timer);
      running.current = null;
      setBusy(null);
      return;
    }
    flush();
    // A command stopped halfway may have changed files by then, which takes a moment to be written down.
    const cut = latest.current[id].messages.at(-1)?.steps?.at(-1)?.calls.find((c) => c.state === "running" && c.tool === "run_command");
    const find = async (tries: number) => {
      const { files, more, missed } = await api.changed(id, cut!.id).catch(() => ({ files: [], more: 0, missed: [] }));
      if (!latest.current[id]) return;
      const count = files.length + more + missed.length;
      if (count) save(put(id, (c) => alterCall(c, cut!.id, { files: count })));
      // A big folder takes a while to look through.
      else if (tries) setTimeout(find, 2000, tries - 1);
    };
    if (cut && stop.signal.reason !== "removed") setTimeout(find, 1000, 15);
    // Tools it did not get to.
    alter((m) => (m.steps ? { ...m, steps: m.steps.map((s) => ({ ...s, calls: s.calls.map((c) => (["waiting", "asking", "running"].includes(c.state) ? { ...c, state: "stopped" as const } : c)) })) } : m));
    alter((m) => (m.takes ? { ...m, takes: m.takes.map((t, n) => (n === m.at ? taken(m) : t)) } : m));
    const end = latest.current[id].messages.at(-1)!;
    const last = end.problem ? `It stopped with a problem: ${end.problem}` : end.text || (end.stopped ? "Stopped before it answered." : "");
    if (stop.signal.reason !== "removed") report("Stop", { last_assistant_message: last, tools_used: used });
    // Stopped for something said since, before there was anything to keep.
    const instead = stop.signal.reason === INSTEAD;
    if (instead && !end.text && !end.thinking && !end.steps && !end.takes) put(id, (c) => ({ ...c, messages: c.messages.slice(0, -1) }));
    running.current = null;
    setBusy(null);
    // Stopped by you, or gone wrong: what waits is left for you to send.
    if ((whole || instead) && queued.current[id]) setDue(id);
    // A chat deleted while it was being answered stays deleted.
    if (stop.signal.reason !== "removed") save(latest.current[id]);
  };
  const useSkill = async ({ tool }: Offered, given: Record<string, unknown>, chat: Chat) => {
    const skill = skillNamed(String(given.name ?? given.skill ?? ""), chat, free.current);
    const none = { images: [], files: undefined, partial: undefined };
    if (!skill) return { ...none, text: "There is no skill by that name.", failed: true };
    try {
      const { text } = await (tool.name === "use_skill" ? api.skillText(skill.id) : api.skillFile(skill.id, String(given.file ?? "")));
      const more = tool.name === "use_skill" && skill.files.length ? `\n\nFiles that come with it, to be read with read_skill_file: ${skill.files.slice(0, 60).join(", ")}. They are in ${skill.id}` : "";
      return { ...none, text: text + more, failed: false };
    } catch (why) {
      return { ...none, text: (why as Error).message, failed: true };
    }
  };
  const writingId = useRef("");
  /** What Prism is told goes one after the other, in the order it happened. */
  const told = useRef<Promise<string | null>>(Promise.resolve(null));

  /** Skills with what they say, as they are now. */
  const withWords = (some: { id: string; name: string; files: string[] }[]): Promise<Given[]> => Promise.all(some.map(async ({ id, name, files }) => ({ id, name, files, text: (await api.skillText(id)).text })));

  const asMessage = async (text: string, files: Attachment[], picked: Skill[]): Promise<Message> => {
    // Without a skill that is gone by now, rather than not at all.
    const given = await withWords(picked).catch((why) => (tell(why), []));
    return { role: "user", text, ...(files.length ? { files } : {}), ...(given.length ? { skills: given } : {}) };
  };
  const send = async (id: string, text: string, files: Attachment[], picked: Skill[]) => {
    const given = await withWords(picked);
    save(
      put(id, (c) => ({
        ...c,
        title: c.messages.length && !c.unnamed ? c.title : nameFor(text, files),
        unnamed: false,
        // Said something in again, it is no longer put away.
        archived: false,
        updated: Date.now(),
        messages: [...c.messages, { role: "user", text, ...(files.length ? { files } : {}), ...(given.length ? { skills: given } : {}) }],
      })),
    );
    answer(id);
  };

  const sendQueued = (id: string, it: Queued) => {
    alterQueue(id, (now) => now.filter((q) => q !== it));
    void send(id, it.text, it.files, it.skills).catch(tell);
  };
  /** What waited goes as soon as the reply before it is done, in the order it was said. */
  useEffect(() => {
    if (!due || busy || condensing) return;
    setDue(null);
    const all = queued.current[due] ?? [];
    const next = all.find((q) => q.now) ?? all[0];
    if (next && able && latest.current[due]) sendQueued(due, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when one ends, and not whenever something else changes
  }, [due, busy, condensing]);
  /**
   * Does not wait for the reply to end. In a job it goes in between two steps, so the model keeps its place.
   * A reply without steps has no such place: it is stopped, and a new one is given with this in it.
   */
  const sendNow = (id: string, it: Queued) => {
    if (running.current !== id) return void (running.current || sendQueued(id, it));
    alterQueue(id, (now) => now.map((q) => (q === it ? { ...q, now: true } : q)));
    if (busy === id && !latest.current[id].messages.at(-1)?.steps?.length) halt.current?.abort(INSTEAD);
  };

  /** Puts everything in a setup in place in the open chat. */
  const usePreset = async (preset: Preset) => {
    const all = shelves.flatMap((s) => s.skills).filter((s) => preset.skills.includes(s.id));
    try {
      const { system, effort, temperature, maxTokens, sampling, stop, format, tools } = preset;
      const given = await withWords(all);
      changeChat({ system, effort, temperature, maxTokens, sampling: { ...blank().sampling, ...sampling }, stop, format, tools, skills: given });
      if (preset.model && usable(models).some((m) => keyOf(m) === preset.model)) setPicked(preset.model);
      else if (preset.model) tell(`The model of ${preset.name} is not here now, so the one picked stays.`);
    } catch (why) {
      tell(why);
    }
  };

  /** Shows a new chat made out of this one, in the main window. */
  const showNew = async (next: Chat, answers: boolean) => {
    if (!POPPED) {
      show(next);
      return answers ? answer(next.id) : save(next);
    }
    await save(next);
    tellWindows({ type: "show-chat", id: next.id, answer: answers });
  };

  /** Has the picked model sum up a chat up to message `end`, and shows that it does. */
  const sumUp = async (id: string, end: number, signal: AbortSignal) => {
    setShare(0);
    setCondensing(id);
    try {
      await condense(latest.current[id], end, model!, size, signal, setShare, (condensed) => latest.current[id] && save(put(id, (c) => ({ ...c, condensed }))));
    } finally {
      setCondensing(null);
    }
  };
  /** Asked for by hand. */
  const condenseNow = async () => {
    if (!model || model.raw || running.current) return;
    const id = openId;
    // The last exchange stays word for word.
    const end = latest.current[id].messages.findLastIndex((m) => m.role === "user");
    const stop = new AbortController();
    halt.current = stop;
    running.current = id;
    try {
      await sumUp(id, end, stop.signal);
    } catch (why) {
      if (!stop.signal.aborted) tell(why);
    }
    running.current = null;
    if (!stop.signal.aborted && queued.current[id]) setDue(id);
  };

  // The newest of each is used without the messages being redrawn whenever one of them changes.
  const deeds = useRef<Actions>(null!);
  deeds.current = {
    edit: (n, text) => {
      const now = latest.current[openId];
      const message = { ...now.messages[n], text };
      if (n >= now.messages.length - 2) {
        const reply = now.messages[n + 1];
        put(openId, (c) => ({ ...c, messages: [...c.messages.slice(0, n), message] }));
        follow.toEnd();
        answer(openId, reply ? takesOf(reply) : []);
      } else {
        // Later messages would be lost, so the change is made in a copy.
        const made = copy(now, n);
        void showNew({ ...made, messages: [...made.messages, message], title: nameFor(text, message.files ?? []), unnamed: false }, true);
      }
    },
    again: () => {
      const last = latest.current[openId].messages.at(-1)!;
      put(openId, (c) => ({ ...c, messages: c.messages.slice(0, -1) }));
      follow.toEnd();
      answer(openId, takesOf(last));
    },
    show: (n, at) => save(put(openId, (c) => ({ ...c, messages: c.messages.map((m, i) => (i === n && m.takes ? { ...m, ...m.takes[at], at } : m)) }))),
    branch: (n) => void showNew(copy(latest.current[openId], n + 1), false),
    changed: (call) => {
      const { work } = latest.current[openId];
      // Not done yet: what it would do.
      if (call.state === "asking") return api.previewWork(work!.folder, call.tool, JSON.parse(call.args));
      return api.changed(openId, call.id);
    },
    undo: async (calls, back, anyway) => {
      const id = openId;
      const since: string[] = [];
      for (const [n, call] of calls.entries()) {
        // "Anyway" was said of the first one only.
        const said = await api.undo(id, call.id, back, anyway && n === 0);
        if (!said.done) {
          since.push(...(said.since ?? []));
          break;
        }
        put(id, (c) => alterCall(c, call.id, { undone: back }));
      }
      save(latest.current[id]);
      return since;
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
      changed: (call) => deeds.current.changed(call),
      undo: (...what) => deeds.current.undo(...what),
    }),
    [],
  );

  /** What Explore opens with. */
  const [seek, setSeek] = useState("");
  const toExplore = (words = "") => {
    if (POPPED) return tellWindows({ type: "show-settings", tab: "explore" });
    setSeek(words);
    setTab("explore");
    setPanel(false);
    setPage("settings");
  };
  /** Models that came in are there to pick right away. */
  const settled = overview?.downloads.filter((d) => d.stage === "done").length ?? 0;
  useEffect(() => {
    if (settled) reloadModels();
  }, [settled, reloadModels]);
  /** An engine you added says which models it has once it runs. */
  const otherUp = overview?.other.stage === "ready" && overview.other.id;
  useEffect(() => {
    if (otherUp) reloadModels();
  }, [otherUp, reloadModels]);
  const useModel = (file: string) => {
    void reloadModels();
    setPicked(`${HERE}::${file}`);
    setPage("chat");
  };
  const toSettings = (where?: Tab) => {
    if (where === "explore") return toExplore();
    if (POPPED) return tellWindows({ type: "show-settings", tab: where });
    // Explore asks Hugging Face, so it is not opened again by itself.
    if (where || tab === "explore") setTab(where ?? "chats");
    setPanel(false);
    setPage("settings");
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const with_ = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    const does: Record<string, () => void> = {
      n: newChat,
      b: () => !POPPED && setAside((now) => !now),
      k: () => {
        if (POPPED) return;
        setPage("chat");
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

  const answering = busy === chat.id;
  const follow = useFollow(openId, page === "chat" && has, chat, answering || condensing === chat.id);

  // Nothing but setting up until there is an engine and a model, unless Kyanite was clearly in use before.
  const [setUp, setSetUp] = useState(() => !!POPPED || !!localStorage.getItem(SET_UP));
  const known = !!overview && !!settings && got.things && got.lines;
  const lacking = known && !lines.length && !settings.places.length && (!overview.installed || !usable(models).some((m) => m.place === HERE));
  const first = !setUp && (!known || lacking);
  const wasFirst = useRef(false);
  if (first && known) wasFirst.current = true;
  /** It was being set up a moment ago, so the rest of the app comes in gently. */
  const [arriving, setArriving] = useState(false);
  const enter = () => {
    localStorage.setItem(SET_UP, "1");
    setSetUp(true);
    if (!wasFirst.current) return;
    setArriving(true);
    setTimeout(() => setArriving(false), 800);
  };
  // Before it is drawn, so the app is not seen for a moment and then comes in.
  useLayoutEffect(() => {
    if (!setUp && known && !lacking) enter();
  }, [setUp, known, lacking]);

  const exploring = page === "settings" && tab === "explore";
  const coming = overview?.downloads.find((d) => d.stage === "fetching" || d.stage === "checking");
  const empty = chat.messages.length === 0;
  const last = chat.messages.at(-1);
  const tools = useMemo(() => offered(chat, settings?.servers ?? [], servers, settings?.skills.auto ? skills : []), [chat, settings, servers, skills]);
  const idle = !busy && !condensing && able;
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
        {IS_DESKTOP && <Titlebar title={POPPED ? chat.title : undefined} />}
        <div className={`app${(aside || page === "settings") && !first ? "" : " is-wide"}${first ? " is-first" : arriving ? " is-arriving" : ""}`}>
          {page === "settings" && !first && <SettingsNav tab={tab} prism={!!overview?.prism} coming={coming ? coming.done / coming.total : null} onTab={toSettings} onClose={() => setPage("chat")} />}
          {aside && !first && page === "chat" && (
            <nav className="sidebar">
              <div className="brand">
                <Logo />
                Kyanite
              </div>
              <button className="button new-chat" onClick={newChat}>
                + New chat
              </button>
              <input ref={finder} className="find" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFind("")} placeholder="Search chats" aria-label="Search chats" />
              <ChatList lines={lines} openId={openId} out={out} busy={busy} asking={asking} find={find} act={listActions} />
              <div className="sidebar-foot">
                {coming && (
                  <button className="foot-button foot-fetching" onClick={() => toExplore()} title={coming.name}>
                    <span>
                      <i>↓</i> {coming.stage === "checking" ? "Checking a model" : `Getting a model · ${Math.floor((coming.done / coming.total) * 100)}%`}
                    </span>
                    <CodeBar max={coming.total} value={coming.done} rows={2} label="How far the download is" />
                  </button>
                )}
                <button className="foot-button" onClick={() => toSettings()}>
                  <i>⚙</i> Settings
                </button>
              </div>
            </nav>
          )}
          <main className="main">
            <div className={empty && page === "chat" ? "" : "is-behind"}>
              <LogoBackdrop />
            </div>
            {(!first || exploring) && (
              <>
                {first && (
                  <header className="main-header">
                    <h1>Explore models</h1>
                    <i />
                    <button className="button" onClick={() => setPage("chat")}>
                      Back
                    </button>
                  </header>
                )}
                {page === "chat" && (
                  <header className="main-header">
                    {!POPPED && (
                      <button className="icon" onClick={() => setAside(!aside)} aria-label={aside ? "Hide the chat list" : "Show the chat list"}>
                        ☰
                      </button>
                    )}
                    <ModelPicker models={models} offline={offline} picked={model} engine={engine ?? null} other={overview?.other ?? null} added={settings?.places.filter((p) => p.command) ?? []} onPick={(m) => setPicked(keyOf(m))} onRefresh={reloadModels} onLook={() => lookNow.current()} onError={tell} onAdd={() => toSettings("models")} onFind={() => toExplore()} />
                    <i />
                      <Presets presets={settings?.presets ?? []} chat={chat} model={picked} onUse={usePreset} onKeep={(name) => changeSettings({ presets: [...(latestSettings.current?.presets ?? []), presetOf(chat, picked, name)] }).then((why) => why && tell(why))} onSettings={() => toSettings("presets")} />
                      {IS_DESKTOP && !POPPED && (
                        <button className="icon" disabled={busy === chat.id} onClick={() => void toWindow(openId)} aria-label="Open this chat in its own window" title="Open this chat in its own window">
                          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M6.5 3H4a1.5 1.5 0 0 0-1.5 1.5V12A1.5 1.5 0 0 0 4 13.5h7.5A1.5 1.5 0 0 0 13 12V9.500M9.500 2.500h4v4M13.200 2.800 7.500 8.500" />
                          </svg>
                        </button>
                      )}
                      <button className={`button${panel ? " is-on" : ""}`} onClick={() => setPanel(!panel)}>
                        Chat settings
                      </button>
                  </header>
                )}
                {!reached && <p className="banner">Waiting for the app's own engine room to answer.</p>}
                {problem && (
                  <p className="banner is-bad">
                    {problem}
                    <button onClick={() => setProblem(null)}>Dismiss</button>
                  </p>
                )}
                {overview && !POPPED && !(page === "settings" && tab === "update") && <UpdateBanner update={overview.update} waiting={writing} onProblem={tell} />}
                {overview && !POPPED && !(page === "settings" && tab === "about") && <EngineBanner setup={overview.setup} onProblem={tell} />}
                {page === "settings" && tab === "explore" ? (
                  <Explore key={seek} start={seek} overview={overview} downloads={overview?.downloads ?? []} settings={settings} change={changeSettings} onLook={() => lookNow.current()} onUse={useModel} onError={tell} />
                ) : page === "settings" && tab !== "explore" ? (
                  <SettingsPage onFind={toExplore} onModels={reloadModels} settings={settings} models={models} loras={loras} shelves={shelves} servers={servers} overview={overview} tab={tab} onChange={changeSettings} act={listActions} onSkills={reloadSkills} onLines={reloadLines} waiting={writing} />
                ) : !has ? null : (
                  <>
                    <div
                      className="messages"
                      ref={follow.box}
                      {...follow.on}
                    >
                      {empty ? (
                        <div className="hello">
                          {overview && !overview.installed && (!model || model.place === HERE) && <EngineSetup overview={overview} onProblem={setProblem} />}
                          <h1>{!model ? "No models yet" : model.raw ? model.name : "Ready when you are"}</h1>
                          {model?.raw ? (
                            <RawModel model={model} onFind={toExplore} />
                          ) : (
                            <p>
                              {!model
                                ? models.length
                                  ? "The models in your folders are safetensors, which Kyanite can't run yet. Pick one in the list above to see what it needs."
                                  : "Get one from Hugging Face right here, or add the folder your .gguf model files are in."
                                : model.place === HERE
                                  ? `${model.name} runs on this PC. Nothing you say leaves it.`
                                  : `${model.name} runs on ${model.placeLabel}.`}
                            </p>
                          )}
                          {!model && (
                            <div className="hello-does">
                              <button className="button is-primary" onClick={() => toExplore()}>
                                Find a model
                              </button>
                              <button className="button" onClick={() => toSettings("models")}>
                                Add a model folder
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="column" ref={follow.column}>
                          {chat.messages.map((message, n) => {
                            const writing = n === chat.messages.length - 1 && busy === chat.id && message.role === "assistant";
                            return [
                              chat.condensed?.upTo === n && (
                                <Condensed key="condensed" it={chat.condensed} again={!!settings?.condense && model?.place === HERE} onBack={idle ? () => save(put(chat.id, (c) => ({ ...c, condensed: undefined }))) : undefined} />
                              ),
                              <Reply
                                key={`${chat.id} ${n}`}
                                message={message}
                                n={n}
                                last={n >= chat.messages.length - (message.role === "user" ? 2 : 1)}
                                free={idle}
                                writing={writing}
                                loading={writing && stage === "loading"}
                                condensing={writing && condensing === chat.id}
                                act={act}
                              />,
                            ];
                          })}
                          {condensing === chat.id && <Condensing share={share} loading={stage === "loading"} />}
                        </div>
                      )}
                    </div>
                    {follow.away && (
                      <div className="to-end">
                        <button onClick={follow.toEnd} aria-label="To the end of the chat">
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M8 3v10M3.8 8.8 8 13l4.2-4.2" />
                          </svg>
                        </button>
                      </div>
                    )}
                    <Composer
                      key={chat.id}
                      chatId={chat.id}
                      ready={able && reached}
                      sees={info ? info.sees : (model?.vision ?? null)}
                      hears={info ? info.hears : model?.vision === false ? false : null}
                      busy={busy === chat.id || condensing === chat.id}
                      elsewhere={condensing && condensing !== chat.id ? "Another chat is being condensed" : busy && busy !== chat.id ? (asking ? "Another chat is waiting for your OK" : "Another chat is being answered") : null}
                      prompts={settings?.prompts ?? []}
                      skills={skills}
                      folder={!!chat.work}
                      onSkills={() => toSettings("skills")}
                      onPrompts={() => toSettings("prompts")}
                      queue={queue[chat.id] ?? []}
                      onSend={(...what) => {
                        follow.toEnd();
                        void send(chat.id, ...what).catch(tell);
                      }}
                      onQueue={(text, files, skills) => alterQueue(chat.id, (now) => [...now, { id: callId(), text, files, skills }])}
                      onNow={(it) => sendNow(chat.id, it)}
                      onUnqueue={(it) => alterQueue(chat.id, (now) => now.filter((q) => q !== it))}
                      onStop={() => halt.current?.abort()}
                      controls={
                        <>
                          <Folder
                            work={chat.work}
                            recent={settings?.work.recent ?? []}
                            usual={settings?.work.mode ?? "ask"}
                            running={(overview?.running ?? []).filter((r) => r.chat === chat.id)}
                            shaped={!!chat.format}
                            onChange={(work) => {
                              changeChat({ work });
                              if (!work) return;
                              const recent = [work.folder, ...(settings?.work.recent ?? []).filter((f) => f !== work.folder)].slice(0, 8);
                              if (settings && recent.join() !== settings.work.recent.join()) void changeSettings({ work: { ...settings.work, recent } });
                            }}
                            onStop={(id) => api.stopCommand(chat.id, id).then(() => lookNow.current()).catch(tell)}
                            onError={tell}
                          />
                          <Effort effort={chat.effort} info={info} local={local} onPick={(effort) => changeChat({ effort })} />
                          <Tools on={chat.tools} servers={settings?.servers ?? []} states={servers} info={info} onChange={(tools) => changeChat({ tools })} onSettings={() => toSettings("tools")} />
                        </>
                      }
                      meter={
                        <Context
                          chat={chat}
                          tools={tools}
                          model={able && model?.place === HERE ? model.id : null}
                          ready={loaded}
                          size={size}
                          writing={busy === chat.id ? (last?.stats?.tokens ?? 0) : null}
                          condensing={!!condensing}
                          onCondense={condenseNow}
                        />
                      }
                    />
                    {panel && <ChatPanel chat={chat} local={local} skills={skills} words={withWords} onError={tell} onClose={() => setPanel(false)} onChange={changeChat} />}
                  </>
                )}
              </>
            )}
          </main>
          {first && known && !exploring && <FirstSetup onFind={() => toExplore()} onLook={() => lookNow.current()} overview={overview} settings={settings} models={usable(models).filter((m) => m.place === HERE)} change={changeSettings} onSkip={enter} />}
        </div>
      </div>
      {asked && (
        <Dialog question title={asked === "busy" ? "Kyanite is still busy" : "Kyanite will keep running"} onClose={() => setAsked(null)}>
          <p>
            {asked === "first"
              ? "You turned that on in Settings."
              : bringing
                ? "Something is still downloading. If you quit, it goes on from there the next time you open Kyanite."
                : writing || Object.values(busyOut.current).some(Boolean)
                  ? "A reply is still being written. If you quit, what is there so far is kept."
                  : "It has just finished."}
          </p>
          <p>In the background, Kyanite stays in the system tray. Click its icon to open it, or right-click it to quit.</p>
          <div className="dialog-row">
            <button className="button" onClick={quit}>
              Quit
            </button>
            <button className="button is-primary" onClick={goAway}>
              Keep going in the background
            </button>
          </div>
        </Dialog>
      )}
    </>
  );

  function changeChat(change: Partial<Chat>) {
    const id = openId;
    put(id, (c) => ({ ...c, ...change }));
    // Once you pause, not on every key. A chat with nothing in it yet is saved with its first message.
    if (saving.current && saving.current.id !== id) settle();
    window.clearTimeout(saving.current?.timer);
    saving.current = { id, timer: window.setTimeout(settle, 500) };
  }
}
