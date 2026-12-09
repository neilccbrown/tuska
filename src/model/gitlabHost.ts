// Pure helpers about GitLab addresses (no platform, so they can be unit tested).

/**
 * The GitLab an error from an anonymous GitLab request names. The backend ends those errors with
 * "(not signed in to https://host…)" (see glFetch in electron/gitlab.ts).
 */
export function signInHostIn(text: string | undefined): string | undefined {
  return /\(not signed in to (https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?)/.exec(text ?? '')?.[1]
}

/** GitLab's own page for registering an OAuth application under the user's profile. */
export const applicationsPage = (base: string) => `${base}/-/user_settings/applications`
