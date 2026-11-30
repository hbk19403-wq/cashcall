// The one place that says who may use the admin area and the /api/admin routes.
// The demo login is NOT an admin: its password is shared with prospects, and admin routes
// read every client's email and change subscriptions with the service role.
export const ADMIN_EMAILS: readonly string[] = ["hbk19403@gmail.com"];

export function isAdminEmail(email: string | null | undefined): boolean {
  return !!email && ADMIN_EMAILS.includes(email.trim().toLowerCase());
}
