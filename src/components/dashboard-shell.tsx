import { Activity, BookOpen, Brain, ChartNoAxesCombined, ClipboardList, Cpu, Database, HandCoins, LayoutDashboard, LogOut, Radar, Search, Target, TrendingUp } from "lucide-react";
import Link from "next/link";
import { signOut } from "@/app/actions";
import type { View } from "@/lib/views";
import { MobileWorkspaceMenu, ThemeToggle } from "./dashboard-controls";
import { Button } from "./ui/button";

export type { View };

export const sections = [
  { id: "overview", label: "Command Center", mobileLabel: "Home", icon: LayoutDashboard, href: "/" },
  { id: "focus", label: "Focus", icon: Target, href: "/?view=focus" },
  { id: "trends", label: "AI Trends", mobileLabel: "Trends", icon: TrendingUp, href: "/?view=trends", kind: "trend" },
  { id: "technologies", label: "New Technologies", icon: Cpu, href: "/?view=technologies", kind: "technology" },
  { id: "startups", label: "Funded Startups", mobileLabel: "Startups", icon: HandCoins, href: "/?view=startups", kind: "startup" },
  { id: "cognition", label: "Human Cognition", mobileLabel: "Mind", icon: Brain, href: "/?view=cognition", kind: "cognition" },
  { id: "papers", label: "Research Papers", icon: BookOpen, href: "/?view=papers", kind: "paper" },
  { id: "patterns", label: "Patterns", icon: ChartNoAxesCombined, href: "/?view=patterns" },
  { id: "stories", label: "All Updates", icon: ClipboardList, href: "/?view=stories" },
  { id: "sources", label: "Source Explorer", icon: Database, href: "/?view=sources" },
  { id: "health", label: "System Health", icon: Activity, href: "/?view=health" },
] as const satisfies readonly ({ id: View } & Record<string, unknown>)[];

const mobileTabs = sections.filter((section) => "mobileLabel" in section);
const mobileMenuSections = sections.filter((section) => !("mobileLabel" in section));

function Brand({ className }: { className: string }) {
  return <Link prefetch={false} href="/" className={`brand ${className}`}><span className="brand-mark"><Radar size={20} /></span><span>Intelligence OS</span></Link>;
}

export function DashboardShell({ selected, children }: { selected: View; children: React.ReactNode }) {
  return (
    <div className="shell">
      <a href="#workspace-content" className="skip-workspace">Skip to content</a>
      <aside className="sidebar">
        <Brand className="sidebar-brand" />
        <nav className="nav" aria-label="Workspace">
          {sections.map(({ id, label, href, icon: Icon }) => (
            <Link prefetch={false} key={id} href={href} aria-current={id === selected ? "page" : undefined}>
              <Icon size={17} strokeWidth={1.7} /> {label}
            </Link>
          ))}
        </nav>
        <form action={signOut} className="sign-out">
          <Button variant="ghost" type="submit"><LogOut size={17} /> Sign out</Button>
        </form>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <Link prefetch={false} href="/" className="mobile-brand brand-mark" aria-label="Intelligence OS home"><Radar size={18} aria-hidden="true" /></Link>
          <span className="topbar-page">{sections.find(({ id }) => id === selected)?.label}</span>
          <div className="topbar-actions">
            <span className="time-zone">Asia/Kolkata</span>
            <Link prefetch={false} href="/?view=stories" className="mobile-search" aria-label="Search all updates"><Search size={20} aria-hidden="true" /></Link>
            <ThemeToggle />
          </div>
        </header>
        <main id="workspace-content" className="content" tabIndex={-1}>{children}</main>
      </div>
      <nav className="mobile-nav" aria-label="Workspace">
        {mobileTabs.map(({ id, mobileLabel, label, href, icon: Icon }) => (
          <Link prefetch={false} key={id} href={href} className="mobile-tab" aria-label={label} aria-current={id === selected ? "page" : undefined}>
            <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
            <span>{mobileLabel}</span>
          </Link>
        ))}
        <MobileWorkspaceMenu active={mobileMenuSections.some(({ id }) => id === selected)}>
          <ul className="mobile-menu-links">
            {mobileMenuSections.map(({ id, label, href, icon: Icon }) => (
              <li key={id}>
                <Link prefetch={false} href={href} aria-current={id === selected ? "page" : undefined}>
                  <Icon size={19} strokeWidth={1.8} aria-hidden="true" /> {label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="mobile-menu-actions">
            <ThemeToggle showLabel />
            <form action={signOut}>
              <Button variant="ghost" type="submit"><LogOut size={18} aria-hidden="true" /> Sign out</Button>
            </form>
          </div>
        </MobileWorkspaceMenu>
      </nav>
    </div>
  );
}
