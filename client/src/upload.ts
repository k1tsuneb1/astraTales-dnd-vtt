const MAX_CLIENT_UPLOAD_BYTES = 10 * 1024 * 1024;

export async function uploadImageFile(
  file: File,
  userId: string
): Promise<string> {
  if (file.size === 0) throw new Error("Файл пустой");
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    throw new Error("Файл больше 10 МБ");
  }
  if (!userId || userId === "undefined") {
    throw new Error("Не передан ID пользователя (userId пуст)");
    }
  const res = await fetch("/api/upload", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "x-user-id": userId,
    },
    body: file,
  });

  const data = (await res.json().catch(() => null)) as
    | { ok: true; url: string }
    | { ok: false; error?: string }
    | null;

  if (!res.ok || !data || !data.ok) {
    const msg =
      data && "error" in data && data.error
        ? data.error
        : `Ошибка загрузки (${res.status})`;
    throw new Error(msg);
  }

  return data.url;
}

export async function mirrorRemoteImage(
  url: string,
  userId: string
): Promise<string> {
  const res = await fetch("/api/upload/from-url", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-user-id": userId,
    },
    body: JSON.stringify({ url }),
  });
  if (!userId || userId === "undefined") {
    throw new Error("Не передан ID пользователя (userId пуст)");
    }
  const data = (await res.json().catch(() => null)) as
    | { ok: true; url: string }
    | { ok: false; error?: string }
    | null;

  if (!res.ok || !data || !data.ok) {
    const msg =
      data && "error" in data && data.error
        ? data.error
        : `Не удалось сохранить аватар локально (${res.status})`;
    throw new Error(msg);
  }

  return data.url;
}