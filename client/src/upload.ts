const MAX_CLIENT_UPLOAD_BYTES = 10 * 1024 * 1024;

export async function uploadImageFile(
  file: File
): Promise<string> {
  if (file.size === 0) throw new Error("Файл пустой");
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    throw new Error("Файл больше 10 МБ");
  }
  const res = await fetch("/api/upload", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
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
  url: string
): Promise<string> {
  const res = await fetch("/api/upload/from-url", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ url }),
  });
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
