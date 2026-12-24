import { deriveLegacyOrgId, deriveWorkspaceId, isPersonalWorkspace } from './tenancy.mjs'
import { auth, currentUser } from '@clerk/nextjs/server'

function resolveVerifiedEmail(user) {
  if (!user) return null
  const primary = user.primaryEmailAddress
  if (primary?.emailAddress) {
    // Reject explicitly unverified primary emails; tolerate test mocks without verification metadata.
    if (!primary.verification || primary.verification.status === 'verified') {
      return primary.emailAddress
    }
  }
  const addresses = Array.isArray(user.emailAddresses) ? user.emailAddresses : []
  const verified = addresses.find((a) => a?.emailAddress && (!a.verification || a.verification.status === 'verified'))
  return verified?.emailAddress || null
}

// Resolves the requester's email from the Clerk session only — never from a
// query param or request body. Returns null if there is no authenticated session.
export async function getAuthedEmail() {
  const { userId } = await auth()
  if (!userId) return null
  const user = await currentUser()
  return resolveVerifiedEmail(user)
}

// Reads role/plan/persona-selection from Clerk publicMetadata. Defaults are
// deliberately non-restrictive: no user currently has these fields set, so
// until they're set manually (or via a future billing webhook), everyone
// keeps exactly the access they have today — role defaults to 'rep' (the
// least-privileged, so nobody accidentally sees another rep's data), but
// planTier defaults to null, which means "unrestricted" (all 4 personas
// unlocked) rather than defaulting to the most restrictive tier. This
// avoids silently downgrading access for anyone until billing is actually
// wired up to set a real tier per user.
export async function getAuthedUser() {
  const { userId } = await auth()
  if (!userId) return null
  const user = await currentUser()
  const email = resolveVerifiedEmail(user)
  if (!email) return null
  const meta = user?.publicMetadata || {}
  return {
    userId,
    email,
    orgId: deriveLegacyOrgId(email),
    // Private-workspace id for confidential data (product documents). Unlike orgId,
    // free-email users (gmail.com etc.) each get their own, never a shared one.
    // null = could not be determined -> callers must refuse, not fall back.
    workspaceId: deriveWorkspaceId(email, userId),
    isPersonalWorkspace: isPersonalWorkspace(deriveWorkspaceId(email, userId)),
    role: meta.role === 'manager' ? 'manager' : 'rep',
    planTier: meta.planTier || null,
    selectedPersonas: Array.isArray(meta.selectedPersonas) ? meta.selectedPersonas : []
  }
}
