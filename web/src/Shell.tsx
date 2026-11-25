import { AI_PAGE_CAPS } from "./aiAccess";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { loadSavedTexts } from "./messages";
import { Link, NavLink, useLocation, useNavigationType } from "react-router-dom";
import {
  Inbox as InboxIcon,
  LayoutDashboard,
  Users,
  ClipboardCheck,
  Library,
  MessagesSquare,
  Megaphone,
  BarChart3,
  BellRing,
  IdCard,
  FileSignature,
  Wallet,
  CalendarDays,
  Settings,
  LogOut,
  Moon,
  Sun,
  Monitor,
  KanbanSquare,
  LayoutTemplate,
  Sparkles,
  ScrollText,
  FolderOpen,
  GraduationCap,
  BookOpenCheck,
  Briefcase,
  FileExclamationPoint,
} from "lucide-react";
import { Elara } from "./components/Elara";
import { AppBar } from "./components/AppBar";
import { ChatButton, ChatPanel, useTeamChat } from "./components/TeamChat";
import { TutorProvider } from "./components/elara/Tutor";
import { ProtectedStatus } from "./components/Protected";
import { SeasonMenuFrame, SeasonMenuTop, useChristmas } from "./components/Season";
import { useAuth } from "./auth";
import { initials } from "./api";
import type { Theme } from "./ui";

type NavItem = { to: string; label: string; icon: typeof Users; cap?: string[]; soon?: boolean; count?: number; urgent?: boolean };
/** A section: one menu entry for several pages, with the pages as tabs across the top (as in Ops). */
type NavSection = { id: string; label: string; icon: typeof Users; members: NavItem[] };
type NavEntry = NavItem | NavSection;
type NavGroup = { label?: string; items: NavEntry[] };

const isSection = (e: NavEntry): e is NavSection => "members" in e;
/** The page or one of its own pages (a candidate, a contract…). */
const under = (path: string, to: string) => path === to || path.startsWith(`${to}/`);
const LAST_KEY = "hr.section.last";
function readLast(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** counts: results waiting for HR to confirm (and how many of those the AI couldn't mark), for the menu badge. */
export function Shell({ children, counts }: { children: ReactNode; counts?: { toConfirm?: number; aiFailed?: number; reminders?: number; remindersUrgent?: boolean } }) {
  const { me, can, logout, theme, setTheme } = useAuth();
  const [open, setOpen] = useState(false);
  const xmas = useChristmas();
  const chat = useTeamChat();
  const loc = useLocation();
  const how = useNavigationType();
  // HR's wording of the messages (Settings › Messages), ready before anyone opens one
  const myId = me?.id;
  useEffect(() => {
    if (myId) void loadSavedTexts(true);
  }, [myId]);
  // a new page opens at its top; Back and Forward leave the browser to put you where you were
  useEffect(() => {
    setOpen(false);
    if (how !== "POP") window.scrollTo(0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.pathname]);

  const groups: NavGroup[] = [
    { items: [{ to: "/", label: "Dashboard", icon: LayoutDashboard }] },
    {
      label: "Recruitment",
      items: [
        {
          id: "hiring",
          label: "Hiring",
          icon: Briefcase,
          members: [
            { to: "/vacancies", label: "Vacancies & adverts", icon: Megaphone, cap: ["recruit"] },
            { to: "/candidates", label: "Candidates", icon: Users, cap: ["recruit", "assess", "interview"] },
            { to: "/pipeline", label: "Pipeline", icon: KanbanSquare, cap: ["recruit", "assess", "interview"] },
            { to: "/interviews", label: "Interviews", icon: MessagesSquare, cap: ["interview"] },
            { to: "/reports/hiring", label: "Hiring report", icon: BarChart3, cap: ["recruit"] },
          ],
        },
        {
          id: "assessments",
          label: "Assessments",
          icon: ClipboardCheck,
          members: [
            { to: "/tests", label: "Results", icon: ClipboardCheck, cap: ["assess"], count: counts?.toConfirm ?? 0, urgent: !!counts?.aiFailed },
            { to: "/assessments/templates", label: "Templates", icon: LayoutTemplate, cap: ["assess"] },
            { to: "/questions", label: "Question bank", icon: Library, cap: ["assess"] },
          ],
        },
      ],
    },
    {
      label: "Team",
      items: [
        { to: "/reminders", label: "Reminders", icon: BellRing, cap: ["team", "pay"], count: counts?.reminders ?? 0, urgent: !!counts?.remindersUrgent },
        { to: "/team", label: "Employees", icon: IdCard, cap: ["team"] },
        {
          id: "documents",
          label: "Documents",
          icon: FolderOpen,
          members: [
            { to: "/inbox", label: "Inbox", icon: InboxIcon, cap: ["team"] },
            { to: "/contracts", label: "Contracts", icon: ScrollText, cap: ["team"] },
            { to: "/letters", label: "Letters", icon: FileSignature, cap: ["team"] },
            { to: "/hr-documents", label: "Warnings & forms", icon: FileExclamationPoint, cap: ["team"] },
            { to: "/templates", label: "Document templates", icon: LayoutTemplate, cap: ["team"] },
          ],
        },
        {
          id: "training",
          label: "Training",
          icon: GraduationCap,
          members: [
            { to: "/academy", label: "Academy", icon: GraduationCap, cap: ["academy"] },
            { to: "/knowledge", label: "Knowledge checks", icon: BookOpenCheck, cap: ["team"] },
          ],
        },
        {
          id: "leave-pay",
          label: "Leave & pay",
          icon: CalendarDays,
          members: [
            { to: "/leave", label: "Leave", icon: CalendarDays, cap: ["team"] },
            { to: "/pay", label: "Pay", icon: Wallet, cap: ["pay"] },
          ],
        },
      ],
    },
    {
      label: "Admin",
      items: [
        { to: "/ai", label: "AI features", icon: Sparkles, cap: AI_PAGE_CAPS },
        { to: "/settings", label: "Settings", icon: Settings },
      ],
    },
  ];

  const allowed = (i: NavItem) => !i.cap || i.cap.some((c) => can(c));
  // A section keeps the pages this person may open; with only one left it is that page, plainly.
  const visible = groups
    .map((g) => ({
      ...g,
      items: g.items.flatMap((e): NavEntry[] => {
        if (!isSection(e)) return allowed(e) ? [e] : [];
        const members = e.members.filter(allowed);
        return members.length > 1 ? [{ ...e, members }] : members;
      }),
    }))
    .filter((g) => g.items.length);
  const sections = visible.flatMap((g) => g.items.filter(isSection));
  const here = sections.find((s) => s.members.some((m) => under(loc.pathname, m.to)));
  // the tabs show on a section's own pages, not on a record opened from one
  const tabsHere = here?.members.some((m) => m.to === loc.pathname) ? here : null;

  // each section opens on the page last used in it
  const [last, setLast] = useState(readLast);
  useEffect(() => {
    const m = here?.members.find((x) => under(loc.pathname, x.to));
    if (!here || !m || last[here.id] === m.to) return;
    const next = { ...last, [here.id]: m.to };
    setLast(next);
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify(next));
    } catch {
      /* private window: it opens on the first page */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.pathname]);

  const nextTheme: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };
  const ThemeIcon = theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;

  // the tutorials wrap the pages too, so a written guide can start its spoken tutorial ("Listen instead")
  return (
    <TutorProvider>
      <div className="app">
        <div className="scrim" data-open={open} onClick={() => setOpen(false)} aria-hidden="true" />
        <nav className="side" data-open={open} aria-label="Main sections">
          {xmas && <SeasonMenuTop />}
          <div className="side-brand">
            <img className="mark" src="/brand/hr-mark-white.png" alt="" />
            <div className="brand-text">
              <img className="word" src="/brand/wordmark-dark.png" alt="Puriflow" />
              <div className="sub">People &amp; HR</div>
            </div>
          </div>
          <div className="side-list">
            <SeasonMenuFrame on={xmas}>
            {visible.map((g, gi) => (
              <div key={gi}>
                {g.label && <div className="side-group">{g.label}</div>}
                {g.items.map((e) => {
                  if (!isSection(e))
                    return (
                      <NavLink key={e.to} to={e.to} end={e.to === "/"} className="nav-item" title={e.count ? `${e.label}: ${e.count} to confirm` : e.label}>
                        <e.icon size={18} strokeWidth={2} aria-hidden="true" />
                        <span className="txt">{e.label}</span>
                        {e.soon ? <span className="soon">Soon</span> : null}
                        <Count n={e.count} urgent={e.urgent} />
                      </NavLink>
                    );
                  const go = e.members.find((m) => m.to === last[e.id]) ?? e.members[0];
                  const n = e.members.reduce((t, m) => t + (m.count ?? 0), 0);
                  return (
                    <Link
                      key={e.id}
                      to={go.to}
                      className="nav-item"
                      data-section={e.id}
                      aria-current={here?.id === e.id ? "page" : undefined}
                      title={n ? `${e.label}: ${n} to confirm` : e.label}
                    >
                      <e.icon size={18} strokeWidth={2} aria-hidden="true" />
                      <span className="txt">{e.label}</span>
                      <Count n={n} urgent={e.members.some((m) => m.urgent)} />
                    </Link>
                  );
                })}
              </div>
            ))}
            </SeasonMenuFrame>
          </div>
          <ProtectedStatus />
          <div className="side-foot">
            <div className="avatar" aria-hidden="true">
              {initials(me?.name ?? "?")}
            </div>
            <div className="who">
              <b>{me?.name}</b>
              <span>{me?.roleLabel}</span>
            </div>
            <button
              className="icon-btn-side theme-btn"
              onClick={() => setTheme(nextTheme[theme])}
              title={`Theme: ${theme} (click to change)`}
              aria-label={`Theme: ${theme}. Change theme`}
            >
              <ThemeIcon size={17} />
            </button>
            <button className="icon-btn-side" onClick={logout} title="Log out" aria-label="Log out">
              <LogOut size={17} />
            </button>
          </div>
        </nav>
        <div className="main" id="main">
          <AppBar onMenu={() => setOpen(true)} extra={<ChatButton chat={chat} />} />
          {tabsHere && <SectionTabs section={tabsHere} />}
          {children}
        </div>
        <Elara />
        <ChatPanel chat={chat} />
      </div>
    </TutorProvider>
  );
}

function Count({ n, urgent }: { n?: number; urgent?: boolean }) {
  if (!n) return null;
  return <span className={`count${urgent ? " urgent" : ""}`}>{n > 99 ? "99+" : n}</span>;
}

/** The pages of one section, across the top of each; on a phone the row scrolls inside itself. */
function SectionTabs({ section }: { section: NavSection }) {
  const row = useRef<HTMLElement>(null);
  const loc = useLocation();
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const on = el.querySelector<HTMLElement>("[aria-current='page']");
    if (on && (on.offsetLeft + on.offsetWidth > el.clientWidth + el.scrollLeft || on.offsetLeft < el.scrollLeft)) el.scrollLeft = on.offsetLeft - 8;
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    check();
    el.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      el.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }, [loc.pathname]);
  return (
    <div className="section-bar no-print">
      <nav ref={row} className="section-tabs" data-more={more} aria-label={section.label} data-testid={`section-tabs-${section.id}`}>
        {section.members.map((m) => (
          <NavLink key={m.to} to={m.to} end className="section-tab">
            <m.icon size={15} aria-hidden="true" />
            {m.label}
            <Count n={m.count} urgent={m.urgent} />
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
