const express = require("express");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cors = require("cors");
require("dotenv").config();
const app = express();
app.use(express.json());

app.use(cors());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl:
    process.env.NODE_ENV === "production"
      ? { rejectUnauthorized: false }
      : false,
});

const JWT_SECRET = process.env.JWT_SECRET;

const initDB = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS tags (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(name, user_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS notes (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(500) NOT NULL DEFAULT 'Untitled',
      body TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS note_tags (
      note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE,
      tag_id INTEGER REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (note_id, tag_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS note_versions (
      id SERIAL PRIMARY KEY,
      note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE,
      title VARCHAR(500) NOT NULL,
      body TEXT NOT NULL,
      saved_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_notes_user_id ON notes(user_id)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_notes_updated_at ON notes(updated_at DESC)
  `);

  console.log("Database initialized");
};

const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing or invalid token" });
  }
  const token = authHeader.split(" ")[1];
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.userId = payload.userId;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
};

app.get("/", (req, res) => {
  res.send("server has stated");
});

app.post("/api/auth/signup", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }
  if (password.length < 6) {
    return res
      .status(400)
      .json({ error: "Password must be at least 6 characters" });
  }
  try {
    const exists = await pool.query("SELECT id FROM users WHERE email = $1", [
      email,
    ]);
    if (exists.rows.length > 0) {
      return res.status(409).json({ error: "Email already registered" });
    }
    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at",
      [email, hash],
    );
    const user = result.rows[0];
    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      expiresIn: "7d",
    });
    return res.status(201).json({
      token,
      user: { id: user.id, email: user.email, created_at: user.created_at },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }
  try {
    const result = await pool.query(
      "SELECT id, email, password_hash, created_at FROM users WHERE email = $1",
      [email],
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: "Invalid credentials" });
    }
    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: "Invalid credentials" });
    }
    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      expiresIn: "7d",
    });
    return res.json({
      token,
      user: { id: user.id, email: user.email, created_at: user.created_at },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/api/notes", authenticate, async (req, res) => {
  const { search, tag, page = 1, limit = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  try {
    let query = `
      SELECT n.id, n.title, n.body, n.created_at, n.updated_at,
        COALESCE(json_agg(DISTINCT jsonb_build_object('id', t.id, 'name', t.name)) FILTER (WHERE t.id IS NOT NULL), '[]') AS tags
      FROM notes n
      LEFT JOIN note_tags nt ON nt.note_id = n.id
      LEFT JOIN tags t ON t.id = nt.tag_id
      WHERE n.user_id = $1
    `;
    const params = [req.userId];
    let paramIndex = 2;

    if (search) {
      query += ` AND (n.title ILIKE $${paramIndex} OR n.body ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    if (tag) {
      query += ` AND n.id IN (
        SELECT nt2.note_id FROM note_tags nt2
        JOIN tags t2 ON t2.id = nt2.tag_id
        WHERE t2.name = $${paramIndex} AND t2.user_id = $1
      )`;
      params.push(tag);
      paramIndex++;
    }

    query += ` GROUP BY n.id ORDER BY n.updated_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(parseInt(limit), offset);

    const countQuery = `
      SELECT COUNT(DISTINCT n.id)
      FROM notes n
      LEFT JOIN note_tags nt ON nt.note_id = n.id
      LEFT JOIN tags t ON t.id = nt.tag_id
      WHERE n.user_id = $1
      ${search ? `AND (n.title ILIKE $2 OR n.body ILIKE $2)` : ""}
      ${tag && search ? `AND n.id IN (SELECT nt2.note_id FROM note_tags nt2 JOIN tags t2 ON t2.id = nt2.tag_id WHERE t2.name = $3 AND t2.user_id = $1)` : ""}
      ${tag && !search ? `AND n.id IN (SELECT nt2.note_id FROM note_tags nt2 JOIN tags t2 ON t2.id = nt2.tag_id WHERE t2.name = $2 AND t2.user_id = $1)` : ""}
    `;
    const countParams =
      search && tag
        ? [req.userId, `%${search}%`, tag]
        : search
          ? [req.userId, `%${search}%`]
          : tag
            ? [req.userId, tag]
            : [req.userId];

    const [notesResult, countResult] = await Promise.all([
      pool.query(query, params),
      pool.query(countQuery, countParams),
    ]);

    const total = parseInt(countResult.rows[0].count);
    return res.json({
      notes: notesResult.rows,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/api/notes/:id", authenticate, async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `SELECT n.id, n.title, n.body, n.created_at, n.updated_at,
        COALESCE(json_agg(DISTINCT jsonb_build_object('id', t.id, 'name', t.name)) FILTER (WHERE t.id IS NOT NULL), '[]') AS tags
       FROM notes n
       LEFT JOIN note_tags nt ON nt.note_id = n.id
       LEFT JOIN tags t ON t.id = nt.tag_id
       WHERE n.id = $1 AND n.user_id = $2
       GROUP BY n.id`,
      [id, req.userId],
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Note not found" });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.post("/api/notes", authenticate, async (req, res) => {
  const { title = "Untitled", body = "", tags = [] } = req.body;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const noteResult = await client.query(
      "INSERT INTO notes (user_id, title, body) VALUES ($1, $2, $3) RETURNING id, title, body, created_at, updated_at",
      [req.userId, title, body],
    );
    const note = noteResult.rows[0];

    await client.query(
      "INSERT INTO note_versions (note_id, title, body) VALUES ($1, $2, $3)",
      [note.id, title, body],
    );

    let noteTags = [];
    if (tags.length > 0) {
      for (const tagName of tags) {
        const tagResult = await client.query(
          "INSERT INTO tags (name, user_id) VALUES ($1, $2) ON CONFLICT (name, user_id) DO UPDATE SET name = EXCLUDED.name RETURNING id, name",
          [tagName.trim(), req.userId],
        );
        const tag = tagResult.rows[0];
        await client.query(
          "INSERT INTO note_tags (note_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [note.id, tag.id],
        );
        noteTags.push(tag);
      }
    }

    await client.query("COMMIT");
    return res.status(201).json({ ...note, tags: noteTags });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});

app.put("/api/notes/:id", authenticate, async (req, res) => {
  const { id } = req.params;
  const { title, body, tags } = req.body;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      "SELECT id FROM notes WHERE id = $1 AND user_id = $2",
      [id, req.userId],
    );
    if (existing.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Note not found" });
    }

    const fields = [];
    const params = [];
    let paramIndex = 1;

    if (title !== undefined) {
      fields.push(`title = $${paramIndex++}`);
      params.push(title);
    }
    if (body !== undefined) {
      fields.push(`body = $${paramIndex++}`);
      params.push(body);
    }
    fields.push(`updated_at = NOW()`);
    params.push(id, req.userId);

    const noteResult = await client.query(
      `UPDATE notes SET ${fields.join(", ")} WHERE id = $${paramIndex++} AND user_id = $${paramIndex} RETURNING id, title, body, created_at, updated_at`,
      params,
    );
    const note = noteResult.rows[0];

    await client.query(
      "INSERT INTO note_versions (note_id, title, body) VALUES ($1, $2, $3)",
      [note.id, note.title, note.body],
    );

    let noteTags = [];
    if (Array.isArray(tags)) {
      await client.query("DELETE FROM note_tags WHERE note_id = $1", [id]);
      for (const tagName of tags) {
        const tagResult = await client.query(
          "INSERT INTO tags (name, user_id) VALUES ($1, $2) ON CONFLICT (name, user_id) DO UPDATE SET name = EXCLUDED.name RETURNING id, name",
          [tagName.trim(), req.userId],
        );
        const tag = tagResult.rows[0];
        await client.query(
          "INSERT INTO note_tags (note_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [note.id, tag.id],
        );
        noteTags.push(tag);
      }
    } else {
      const tagsResult = await client.query(
        "SELECT t.id, t.name FROM tags t JOIN note_tags nt ON nt.tag_id = t.id WHERE nt.note_id = $1",
        [id],
      );
      noteTags = tagsResult.rows;
    }

    await client.query("COMMIT");
    return res.json({ ...note, tags: noteTags });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});

app.delete("/api/notes/:id", authenticate, async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      "DELETE FROM notes WHERE id = $1 AND user_id = $2 RETURNING id",
      [id, req.userId],
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Note not found" });
    }
    return res.json({ message: "Note deleted", id: result.rows[0].id });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/api/notes/:id/versions", authenticate, async (req, res) => {
  const { id } = req.params;
  try {
    const noteCheck = await pool.query(
      "SELECT id FROM notes WHERE id = $1 AND user_id = $2",
      [id, req.userId],
    );
    if (noteCheck.rows.length === 0) {
      return res.status(404).json({ error: "Note not found" });
    }
    const result = await pool.query(
      "SELECT id, note_id, title, body, saved_at FROM note_versions WHERE note_id = $1 ORDER BY saved_at DESC",
      [id],
    );
    return res.json(result.rows);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.post(
  "/api/notes/:id/versions/:versionId/restore",
  authenticate,
  async (req, res) => {
    const { id, versionId } = req.params;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const noteCheck = await client.query(
        "SELECT id FROM notes WHERE id = $1 AND user_id = $2",
        [id, req.userId],
      );
      if (noteCheck.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Note not found" });
      }
      const versionResult = await client.query(
        "SELECT title, body FROM note_versions WHERE id = $1 AND note_id = $2",
        [versionId, id],
      );
      if (versionResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Version not found" });
      }
      const { title, body } = versionResult.rows[0];
      const updated = await client.query(
        "UPDATE notes SET title = $1, body = $2, updated_at = NOW() WHERE id = $3 RETURNING id, title, body, created_at, updated_at",
        [title, body, id],
      );
      await client.query(
        "INSERT INTO note_versions (note_id, title, body) VALUES ($1, $2, $3)",
        [id, title, body],
      );
      await client.query("COMMIT");
      return res.json(updated.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      console.error(err);
      return res.status(500).json({ error: "Internal server error" });
    } finally {
      client.release();
    }
  },
);

app.get("/api/tags", authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT t.id, t.name, COUNT(nt.note_id) AS note_count
       FROM tags t
       LEFT JOIN note_tags nt ON nt.tag_id = t.id
       WHERE t.user_id = $1
       GROUP BY t.id
       ORDER BY t.name ASC`,
      [req.userId],
    );
    return res.json(result.rows);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.delete("/api/tags/:id", authenticate, async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      "DELETE FROM tags WHERE id = $1 AND user_id = $2 RETURNING id",
      [id, req.userId],
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Tag not found" });
    }
    return res.json({ message: "Tag deleted", id: result.rows[0].id });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

const PORT = process.env.PORT || 5000;

initDB()
  .then(() => {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error("Failed to initialize database:", err);
    process.exit(1);
  });
