/**
 * Static HTML + inline script for the engine-hosted /device route.
 *
 * Does the same three things /app/device does in the view, but without a
 * frontend build: check the session, claim the code, approve or deny.
 * Includes a minimal email+password sign-in form when no session is present,
 * so admins who only use the MCP never need the view app running.
 */
export const DEVICE_PAGE_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Approve an agent · b-lang</title>
  <style>
    :root {
      --paper: #f5f1e7;
      --paper-deep: #ece4d2;
      --ink: #2a2520;
      --ink-soft: #645b50;
      --margin-red: #b04545;
      --success: #2e6f4a;
      --danger: #a53232;
      --sketch-radius: 10px;
      --font-hand: 'Georgia', 'Iowan Old Style', 'Palatino Linotype', serif;
      --font-neat: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      --font-type: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      min-height: 100%;
      background: var(--paper);
      color: var(--ink);
      font-family: var(--font-neat);
      font-size: 15px;
      line-height: 1.5;
    }
    body {
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 48px 20px;
    }
    main {
      width: 100%;
      max-width: 560px;
    }
    header { margin-bottom: 24px; }
    .eyebrow {
      color: var(--margin-red);
      font-family: var(--font-type);
      font-size: 11px;
      letter-spacing: 0.22em;
      text-transform: uppercase;
      margin: 0 0 6px;
    }
    h1 {
      font-family: var(--font-hand);
      font-style: italic;
      font-weight: 700;
      font-size: 34px;
      margin: 0;
      color: var(--ink);
    }
    .panel {
      background: var(--paper-deep);
      border: 2px solid var(--ink);
      border-radius: var(--sketch-radius);
      padding: 22px 22px 20px;
      box-shadow: 3px 4px 0 rgba(42, 37, 32, 0.18);
    }
    .panel + .panel { margin-top: 18px; }
    label {
      display: block;
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 6px;
    }
    input[type="text"],
    input[type="email"],
    input[type="password"] {
      width: 100%;
      font: inherit;
      font-family: var(--font-type);
      background: var(--paper);
      color: var(--ink);
      border: 2px solid var(--ink);
      border-radius: 6px;
      padding: 10px 12px;
    }
    input[name="code"] {
      text-transform: uppercase;
      letter-spacing: 0.22em;
      font-size: 18px;
    }
    .row { display: grid; gap: 12px; }
    .buttons {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 18px;
      justify-content: flex-end;
    }
    button {
      font-family: var(--font-hand);
      font-style: italic;
      font-weight: 700;
      font-size: 17px;
      padding: 9px 18px;
      border: 2px solid var(--ink);
      border-radius: var(--sketch-radius);
      background: var(--ink);
      color: var(--paper);
      cursor: pointer;
      box-shadow: 3px 4px 0 rgba(42, 37, 32, 0.4);
      transition: transform 0.08s ease, box-shadow 0.08s ease;
    }
    button:hover:not([disabled]) { transform: translate(1px, 1px); box-shadow: 2px 3px 0 rgba(42, 37, 32, 0.4); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.secondary { background: var(--paper); color: var(--ink); }
    button.danger { background: var(--danger); color: var(--paper); border-color: var(--danger); }
    .muted { color: var(--ink-soft); font-size: 13px; }
    .note { margin: 0 0 14px; color: var(--ink-soft); font-size: 14px; }
    .status {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      font-size: 14px;
      padding: 10px 12px;
      border-radius: 8px;
      margin-top: 14px;
    }
    .status.ok { background: rgba(46, 111, 74, 0.1); color: var(--success); border: 1px solid var(--success); }
    .status.err { background: rgba(165, 50, 50, 0.08); color: var(--danger); border: 1px solid var(--danger); }
    .status.info { background: rgba(42, 37, 32, 0.05); color: var(--ink-soft); border: 1px solid rgba(42, 37, 32, 0.25); }
    [hidden] { display: none !important; }
    .spinner {
      width: 14px;
      height: 14px;
      border: 2px solid currentColor;
      border-top-color: transparent;
      border-radius: 50%;
      animation: spin 0.9s linear infinite;
      display: inline-block;
      vertical-align: -2px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    footer { margin-top: 24px; font-size: 12px; color: var(--ink-soft); text-align: center; }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="eyebrow">Agent sign-in</p>
      <h1>Approve an agent</h1>
      <p class="note">
        An external agent (the b-lang MCP server) asked to act on the shared question bank as an admin.
        Approve only if you started this sign-in and the code below matches the one your agent showed you.
      </p>
    </header>

    <section id="loading" class="panel">
      <span class="spinner" aria-hidden="true"></span>
      <span class="muted"> Checking your session&hellip;</span>
    </section>

    <section id="sign-in" class="panel" hidden>
      <form id="sign-in-form" class="row" autocomplete="on">
        <div>
          <label for="email">Admin email</label>
          <input id="email" name="email" type="email" required autocomplete="email" />
        </div>
        <div>
          <label for="password">Password</label>
          <input id="password" name="password" type="password" required autocomplete="current-password" />
        </div>
        <div class="buttons">
          <button type="submit">Sign in</button>
        </div>
        <div id="sign-in-error" class="status err" hidden></div>
      </form>
    </section>

    <section id="not-admin" class="panel" hidden>
      <p class="note">
        Only admins can approve agent sign-ins. Agents act on the shared question bank, so this needs
        an admin account. If you believe you should have access, ask another admin to upgrade this account.
      </p>
      <div class="buttons">
        <button type="button" class="secondary" id="sign-out">Sign out</button>
      </div>
    </section>

    <section id="approve" class="panel" hidden>
      <form id="approve-form" class="row">
        <div>
          <label for="code">Code from your agent</label>
          <input id="code" name="code" type="text" placeholder="ABCD1234" required autocomplete="off" spellcheck="false" />
        </div>
        <div class="buttons">
          <button type="button" class="secondary" id="deny-btn">Deny</button>
          <button type="submit" id="approve-btn">Approve</button>
        </div>
        <div id="approve-status" class="status info" hidden></div>
      </form>
    </section>

    <footer>Signed in as <span id="who" class="muted">—</span>. <a href="#" id="sign-out-link">Sign out</a></footer>
  </main>

  <script>
    (function() {
      const $ = (id) => document.getElementById(id);
      const sections = {
        loading: $('loading'),
        signIn: $('sign-in'),
        notAdmin: $('not-admin'),
        approve: $('approve'),
      };
      function show(name) {
        for (const key of Object.keys(sections)) sections[key].hidden = key !== name;
      }
      function normalizeCode(value) {
        return (value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
      }
      function setStatus(el, kind, text) {
        if (!text) { el.hidden = true; return; }
        el.hidden = false;
        el.className = 'status ' + kind;
        el.textContent = text;
      }

      const params = new URLSearchParams(location.search);
      const initialCode = normalizeCode(params.get('user_code') || '');
      if (initialCode) $('code').value = initialCode;

      const claimed = new Set();

      async function api(path, init) {
        const options = Object.assign({ credentials: 'include' }, init || {});
        const response = await fetch('/api/auth' + path, options);
        const text = await response.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = { message: text }; }
        if (!response.ok) {
          const message = (body && (body.error_description || body.message || body.error)) || ('HTTP ' + response.status);
          throw new Error(message);
        }
        return body;
      }

      async function claim(code) {
        if (claimed.has(code)) return;
        await api('/device?user_code=' + encodeURIComponent(code), { method: 'GET' });
        claimed.add(code);
      }

      async function refresh() {
        show('loading');
        try {
          const session = await api('/get-session', { method: 'GET' });
          const user = session && session.user;
          if (!user) {
            show('signIn');
            return;
          }
          $('who').textContent = user.email || 'admin';
          if (user.role !== 'admin') {
            show('notAdmin');
            return;
          }
          show('approve');
          if (initialCode) {
            try { await claim(initialCode); } catch (error) {
              setStatus($('approve-status'), 'err', error.message);
            }
          }
        } catch {
          show('signIn');
        }
      }

      $('sign-in-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorEl = $('sign-in-error');
        setStatus(errorEl, 'err', '');
        try {
          await api('/sign-in/email', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: $('email').value.trim(), password: $('password').value }),
          });
          await refresh();
        } catch (error) {
          setStatus(errorEl, 'err', error.message);
        }
      });

      async function decide(action) {
        const code = normalizeCode($('code').value);
        if (!code) return;
        const status = $('approve-status');
        const approveBtn = $('approve-btn');
        const denyBtn = $('deny-btn');
        approveBtn.disabled = true;
        denyBtn.disabled = true;
        setStatus(status, 'info', action === 'approve' ? 'Approving…' : 'Denying…');
        try {
          await claim(code);
          await api('/device/' + action, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userCode: code }),
          });
          if (action === 'approve') {
            setStatus(status, 'ok', 'Approved. Go back to your agent — it will continue on its own.');
          } else {
            setStatus(status, 'info', 'Denied. The agent will not get access.');
          }
        } catch (error) {
          setStatus(status, 'err', error.message || 'That code could not be used. It may have expired.');
          approveBtn.disabled = false;
          denyBtn.disabled = false;
        }
      }

      $('approve-form').addEventListener('submit', (event) => { event.preventDefault(); void decide('approve'); });
      $('deny-btn').addEventListener('click', () => { void decide('deny'); });

      async function signOut() {
        try {
          await api('/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        } catch { /* ignore */ }
        $('who').textContent = '—';
        await refresh();
      }
      $('sign-out').addEventListener('click', (event) => { event.preventDefault(); void signOut(); });
      $('sign-out-link').addEventListener('click', (event) => { event.preventDefault(); void signOut(); });

      void refresh();
    })();
  </script>
</body>
</html>`;
