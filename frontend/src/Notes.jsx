import { useEffect, useState } from "react";
import { request } from "./api";

export default function Notes() {
  const [notes, setNotes] = useState([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  const load = async () => {
    const res = await request("/notes");
    setNotes(res.notes);
  };

  useEffect(() => {
    load();
  }, []);

  const add = async () => {
    await request("/notes", "POST", { title, body, tags: [] });
    setTitle("");
    setBody("");
    load();
  };

  const remove = async (id) => {
    await request(`/notes/${id}`, "DELETE");
    load();
  };

  return (
    <div>
      <h2>Notes</h2>

      <input value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea value={body} onChange={(e) => setBody(e.target.value)} />
      <button onClick={add}>Add</button>

      {notes.map((n) => (
        <div key={n.id}>
          <h3>{n.title}</h3>
          <p>{n.body}</p>
          <button onClick={() => remove(n.id)}>Delete</button>
        </div>
      ))}
    </div>
  );
}
