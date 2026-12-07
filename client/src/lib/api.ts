const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "https://aura-xwnh.onrender.com"
).replace(/\/$/, "");

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}