/** Returns an object's storage key only for the expected public bucket and owner. */
export function getOwnedProductImagePath(imageUrl: string | null | undefined, ownerId: string) {
  if (!imageUrl || !ownerId) return null;

  try {
    const url = new URL(imageUrl);
    const segments = url.pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
    const bucketIndex = segments.findIndex((segment, index) =>
      segment === "public" && segments[index - 1] === "object" && segments[index + 1] === "product-images",
    );
    if (bucketIndex < 0) return null;

    const path = segments.slice(bucketIndex + 2).join("/");
    if (!path.startsWith(`${ownerId}/`) || path.includes("..") || path.includes("\\")) return null;
    return path;
  } catch {
    return null;
  }
}
