"use client"

import { useState, useTransition } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ROLE_LABELS, type WorkspaceRole } from "@/lib/permissions"
import { inviteMember, revokeInvitation } from "@/lib/workspaces/actions"
import type { WorkspaceInvitation, WorkspaceMember } from "@/lib/workspaces/queries"
import { cn } from "@/lib/utils"

/**
 * Who is in the workspace, and who has been asked.
 *
 * Only OWNER and ADMIN reach this screen (`team.manage`), and the database
 * enforces the same rule on both the memberships and the invitations.
 */
export function TeamManager({
  workspaceSlug,
  members,
  invitations,
}: {
  workspaceSlug: string
  members: WorkspaceMember[]
  invitations: WorkspaceInvitation[]
}) {
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<"ADMIN" | "STAFF">("STAFF")
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function run(
    work: () => Promise<{ ok: true } | { ok: false; error: string }>,
    success: string,
    onSuccess?: () => void
  ) {
    startTransition(async () => {
      const result = await work()

      setMessage(
        result.ok ? { ok: true, text: success } : { ok: false, text: result.error }
      )

      if (result.ok) {
        onSuccess?.()
      }
    })
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Invite someone
        </h2>

        <div className="grid max-w-lg gap-4">
          <div className="grid gap-2">
            <Label htmlFor="invite-email">Email address</Label>
            <Input
              id="invite-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="teammate@example.com"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="invite-role">Role</Label>
            <select
              id="invite-role"
              value={role}
              onChange={(event) => setRole(event.target.value as "ADMIN" | "STAFF")}
              className="h-10 rounded-lg border border-white/10 bg-white/[0.02] px-3 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
            >
              <option value="STAFF">Staff — orders, customers and analytics</option>
              <option value="ADMIN">Admin — everything except billing</option>
            </select>
          </div>

          <div>
            <Button
              disabled={pending || email.trim().length === 0}
              onClick={() =>
                run(
                  () => inviteMember({ workspaceSlug, email, role }),
                  "Invitation sent.",
                  () => setEmail("")
                )
              }
              className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              {pending ? "Sending…" : "Send invitation"}
            </Button>
          </div>
        </div>

        {message && (
          <p className={cn("text-sm", message.ok ? "text-emerald-400" : "text-red-400")}>
            {message.text}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Members
        </h2>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {members.map((member) => (
            <li
              key={member.userId}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-white/85">
                  {member.fullName ?? member.email}
                </p>
                <p className="truncate text-xs text-white/40">{member.email}</p>
              </div>
              <span className="shrink-0 text-xs font-medium text-white/50">
                {ROLE_LABELS[member.role as WorkspaceRole] ?? member.role}
                {member.status !== "ACTIVE" ? ` · ${member.status.toLowerCase()}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {invitations.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Outstanding invitations
          </h2>

          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {invitations.map((invitation) => (
              <li
                key={invitation.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-white/85">{invitation.email}</p>
                  <p className="text-xs text-white/40">
                    {ROLE_LABELS[invitation.role as WorkspaceRole] ?? invitation.role} ·
                    expires {invitation.expiresAt.slice(0, 10)}
                  </p>
                </div>

                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () =>
                        revokeInvitation({
                          workspaceSlug,
                          invitationId: invitation.id,
                        }),
                      "Invitation revoked."
                    )
                  }
                  className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/70 hover:bg-white/5 hover:text-white"
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
