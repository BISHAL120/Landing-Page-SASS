"use client"

import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ChevronDownIcon,
  PlusSignIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * The workspace switcher.
 *
 * A workspace-agnostic dashboard is only usable if the other workspaces are one
 * click away: `/dashboard` opens the first one, so without this a merchant with
 * two has no way to reach the second from inside the shell.
 *
 * The menu carries its own `dark` class: the dashboard styles itself with
 * literal colours rather than theme tokens, so an unthemed popover would render
 * light on a near-black page. (The operator console avoids this because its
 * whole wrapper is `dark`.)
 */
export function WorkspaceSwitcher({
  workspaces,
  currentSlug,
  canCreate,
}: {
  workspaces: { slug: string; name: string }[]
  currentSlug: string
  canCreate: boolean
}) {
  const current = workspaces.find((workspace) => workspace.slug === currentSlug)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Switch workspace"
          className="flex min-w-0 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-sm text-white/80 transition-colors hover:bg-white/5 hover:text-white"
        >
          <span className="max-w-[9rem] truncate font-medium">
            {current?.name ?? "Workspace"}
          </span>
          <HugeiconsIcon
            icon={ChevronDownIcon}
            className="size-3.5 shrink-0 text-white/40"
          />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="dark w-64 rounded-xl">
        <DropdownMenuLabel className="text-xs text-white/40">
          Workspaces
        </DropdownMenuLabel>

        {workspaces.map((workspace) => {
          const active = workspace.slug === currentSlug

          return (
            <DropdownMenuItem key={workspace.slug} asChild>
              <Link
                href={`/dashboard/${workspace.slug}`}
                aria-current={active ? "true" : undefined}
                className="flex items-center gap-2"
              >
                <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                {active && (
                  <HugeiconsIcon
                    icon={Tick02Icon}
                    className="size-3.5 shrink-0 text-[#FF5C00]"
                  />
                )}
              </Link>
            </DropdownMenuItem>
          )
        })}

        <DropdownMenuSeparator />

        {canCreate ? (
          <DropdownMenuItem asChild>
            <Link href="/onboarding?new=1" className="flex items-center gap-2">
              <HugeiconsIcon icon={PlusSignIcon} className="size-4" />
              Create workspace
            </Link>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled className="flex items-center gap-2">
            <HugeiconsIcon icon={PlusSignIcon} className="size-4" />
            Workspace limit reached
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
