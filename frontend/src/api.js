const API_URL = import.meta.env.VITE_API_URL;

export const request = async (url, method = "GET", body) => {
  const token = localStorage.getItem("token");

  const res = await fetch(`${API_URL}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Error");
  return data;
};
