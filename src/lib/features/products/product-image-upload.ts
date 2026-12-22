"use client";

import { createSupabaseBrowserClient } from "@/lib/supabase/client";

const extensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export function validateProductImageFile(file: File) {
  if (!extensions[file.type]) return "Choose a JPG, PNG, or WebP image.";
  if (file.size > MAX_IMAGE_BYTES) return "The image must be 5 MB or smaller.";
  return null;
}

export async function uploadProductImage(file: File) {
  const validationError = validateProductImageFile(file);
  if (validationError) throw new Error(validationError);

  const supabase = createSupabaseBrowserClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw new Error("Sign in again before uploading a product image.");

  const path = `${user.id}/${crypto.randomUUID()}.${extensions[file.type]}`;
  const { error } = await supabase.storage
    .from("product-images")
    .upload(path, file, { cacheControl: "31536000", contentType: file.type, upsert: false });
  if (error) throw new Error(`Image upload failed: ${error.message}`);

  const { data } = supabase.storage.from("product-images").getPublicUrl(path);
  return { path, url: data.publicUrl };
}

export async function removeOwnedProductImage(path: string) {
  const supabase = createSupabaseBrowserClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user || !path.startsWith(`${user.id}/`) || path.includes("..")) return false;

  const { error } = await supabase.storage.from("product-images").remove([path]);
  return !error;
}

