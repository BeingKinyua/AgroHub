export type ActionAuthorizationResult =
  | { ok: true; persisted: false }
  | { ok: false; error: string };

export type ServerOperationResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; committed?: boolean; resourceId?: string };

const SERVER_ERROR = "Unable to verify authorization with the server. Please try again.";

export async function requestServerActionAuthorization(
  request: () => Promise<Response>,
): Promise<ActionAuthorizationResult> {
  try {
    const response = await request();
    let body: { ok?: boolean; error?: string; authorized?: boolean; persisted?: boolean } | null = null;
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

    if (body?.ok !== true || body.authorized !== true || body.persisted !== false) {
      return { ok: false, error: SERVER_ERROR };
    }

    return { ok: true, persisted: false };
  } catch {
    return { ok: false, error: SERVER_ERROR };
  }
}

export async function requestServerOperation<T>(
  request: () => Promise<Response>,
  parseData: (body: Record<string, unknown>) => T | null,
): Promise<ServerOperationResult<T>> {
  try {
    const response = await request();
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error =
        typeof body === "object" && body !== null && "error" in body &&
        typeof body.error === "string"
          ? body.error
          : SERVER_ERROR;
      const committed = typeof body === "object" && body !== null &&
        "committed" in body && body.committed === true;
      const resourceId = typeof body === "object" && body !== null &&
        "productId" in body && typeof body.productId === "string"
        ? body.productId
        : undefined;
      return { ok: false, error, ...(committed && { committed }), ...(resourceId && { resourceId }) };
    }
    if (typeof body !== "object" || body === null || !("ok" in body) || body.ok !== true) {
      return { ok: false, error: SERVER_ERROR };
    }
    const data = parseData(body as Record<string, unknown>);
    return data === null
      ? { ok: false, error: SERVER_ERROR }
      : { ok: true, data };
  } catch {
    return { ok: false, error: SERVER_ERROR };
  }
}
