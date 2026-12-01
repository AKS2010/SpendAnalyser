// Minimal Supabase client (Auth + PostgREST over fetch, no SDK) for the `records` table in supabase/schema.sql.
// Every payload is encrypted on the device before upload; the server only stores ciphertext.

export class SyncError extends Error {}

export class SupabaseSync {
  constructor({ url, anonKey }, session, onSession) {
    this.url = url.replace(/\/+$/, '');
    this.key = anonKey;
    this.session = session;
    this.onSession = onSession || (() => {});
  }

  async req(path, { method = 'GET', body, auth = true, headers = {} } = {}) {
    const h = { apikey: this.key, 'Content-Type': 'application/json', ...headers };
    if (auth) {
      await this.ensureToken();
      h.Authorization = `Bearer ${this.session.access_token}`;
    }
    let res;
    try {
      res = await fetch(this.url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) { throw new SyncError('Cannot reach the sync server (offline?)'); }
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
    if (!res.ok) {
      const msg = data?.msg || data?.error_description || data?.message || data?.error || res.statusText;
      throw new SyncError(`${msg} (${res.status})`);
    }
    return data;
  }

  setSession(data) {
    this.session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: { id: data.user?.id, email: data.user?.email },
    };
    this.onSession(this.session);
    return this.session;
  }

  async signUp(email, password) {
    const data = await this.req('/auth/v1/signup', { method: 'POST', auth: false, body: { email, password } });
    if (data?.access_token) return this.setSession(data);
    return null; // email confirmation required
  }

  async signIn(email, password) {
    const data = await this.req('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email, password } });
    return this.setSession(data);
  }

  async ensureToken() {
    if (!this.session?.refresh_token) throw new SyncError('Not signed in');
    if (this.session.expires_at * 1000 - 60000 > Date.now()) return;
    const data = await this.req('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: this.session.refresh_token } });
    this.setSession(data);
  }

  async signOut() {
    try { await this.req('/auth/v1/logout', { method: 'POST' }); } catch { /* token may already be invalid */ }
    this.session = null;
    this.onSession(null);
  }

  // Rows changed after `cursor` (a server sequence number), oldest first.
  async pull(cursor, pageSize = 500) {
    const rows = [];
    for (;;) {
      const page = await this.req(`/rest/v1/records?select=id,kind,payload,client_updated,deleted,seq&seq=gt.${cursor}&order=seq.asc&limit=${pageSize}`);
      rows.push(...page);
      if (page.length < pageSize) break;
      cursor = page[page.length - 1].seq;
    }
    return rows;
  }

  async getOne(id) {
    const rows = await this.req(`/rest/v1/records?select=id,payload&id=eq.${encodeURIComponent(id)}`);
    return rows[0] || null;
  }

  async push(rows) {
    if (!rows.length) return;
    await this.req('/rest/v1/records?on_conflict=user_id,id', {
      method: 'POST', body: rows,
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
  }
}
