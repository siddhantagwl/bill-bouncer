"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "./session-provider";
import { BillBouncerMark } from "./icons";

const NAV_LINKS = [
  { href: "/", label: "Inbox" },
  { href: "/sign", label: "Sign-off queue" },
  { href: "/activity", label: "Activity" },
  { href: "/how-it-works", label: "How it works" },
] as const;

function isActivePath(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export function AppHeader() {
  const pathname = usePathname();
  const { view } = useSession();
  const waitingToSign = view?.drafts.filter((draft) => draft.status === "awaiting-signature").length ?? 0;

  return (
    <header className="border-b border-slate-200 bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/75">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:px-6 md:flex-row md:items-center md:justify-between">
        <Link href="/" className="flex items-center gap-3 rounded-lg" aria-label="Bill Bouncer, go to the inbox">
          <BillBouncerMark className="size-9" />
          <span className="flex flex-col leading-tight">
            <span className="text-lg font-semibold tracking-tight text-slate-900">Bill Bouncer</span>
            <span className="text-xs text-slate-500">for Kettle Creek Heating &amp; Air</span>
          </span>
        </Link>
        <nav aria-label="Main">
          <ul className="-mx-2 flex flex-wrap gap-x-1 gap-y-1 text-sm">
            {NAV_LINKS.map((link) => {
              const active = isActivePath(pathname, link.href);
              return (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-medium sm:px-3 sm:py-2 transition-colors ${
                      active ? "bg-teal-50 text-teal-800" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    {link.label}
                    {link.href === "/sign" && waitingToSign > 0 ? (
                      <span className="rounded-full bg-teal-700 px-1.5 py-px text-xs font-semibold text-white tabular-nums" aria-label={`${waitingToSign} waiting`}>
                        {waitingToSign}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </header>
  );
}
