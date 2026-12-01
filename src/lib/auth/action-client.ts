export type ActionAuthorizationResult =
  | { ok: true }
  | { ok: false; error: string };

const SERVER_ERROR = "Unable to verify authorization with the server. Please try again.";

export async function requestServerActionAuthorization(
  request: () => Promise<Response>,
): Promise<ActionAuthorizationResult> {
  try {
    const response = await request();
    let body: { ok?: boolean; error?: string } | null = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (!response.ok) {
      return {
        ok: false,
        error: body?.error || SERVER_ERROR,
      };
    }

    if (body?.ok !== true) {
      return { ok: false, error: SERVER_ERROR };
    }

    return { ok: true };
  } catch {
    return { ok: false, error: SERVER_ERROR };
  }
}
