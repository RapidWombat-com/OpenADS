import { apiError, json, methodNotAllowed, rejectCrossOrigin, session, type AppContext } from '../api.ts';
import { adminEmails, publicOrigin } from '../config.ts';
import { importTokenKey, open, randomToken, seal, sha256 } from '../crypto.ts';
import { listProjects, listWorkspaceAccounts } from '../store.ts';
import { ownsX } from './owner.ts';
import { codeHash, form, registered, scope, unique } from './registration.ts';

function escapeHtml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function page(nonce: string, uri: string, options: string, proof: string, diagnostics: boolean) {
  const url = new URL(uri);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect an AI assistant · OpenADS</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;font:16px/1.5 system-ui;background:light-dark(#f6f7f6,#121212);color:light-dark(#202521,#f3f5f3)}
main{max-width:28rem;margin:5vh auto;padding:clamp(16px,5vw,32px);border:1px solid #87878755;border-radius:20px;background:light-dark(white,#1d1d1d)}
h1{font-size:1.55rem;letter-spacing:-.03em;margin:20px 0 8px}p,small{color:light-dark(#48534a,#bfc7bf);font-size:.92rem}
b{overflow-wrap:anywhere}button{box-sizing:border-box;font:inherit;width:100%;border-radius:9px;padding:12px;border:1px solid #8888;margin-top:8px}
button{cursor:pointer;background:#82cf89;color:#0d2813;font-weight:600}button:disabled{opacity:.55;cursor:default}
fieldset{min-width:0;border:0;padding:0;margin:20px 0 0}legend{font-weight:600;padding:0}
label{display:flex;align-items:center;gap:12px;padding:12px 0;cursor:pointer;overflow-wrap:anywhere}
input{flex:none;width:19px;height:19px;accent-color:#69bd72;margin:0}
.projects{border:1px solid #8886;border-radius:12px;max-height:34vh;overflow:auto;margin-top:8px}
.projects label{padding:12px}.projects label+label{border-top:1px solid #8884}
.projects label:has(:checked){background:#6abd741a}.projects small{margin-left:auto;white-space:nowrap}
#count{float:right;font-weight:400}legend{width:100%}a{display:block;text-align:center;padding:12px;color:inherit}
</style><main><strong>OpenADS</strong> / AI integrations<h1>Share project reports?</h1>
<p>Only continue if you started this connection. The recipient is</p><b>${escapeHtml(url.origin)}</b>
<p>${local ? 'This is a local app. Verify the port before continuing.' : 'Check the domain carefully. OpenADS has not verified this app.'}</p>
<form method="post"><input type="hidden" name="proof" value="${proof}">
<fieldset><legend>Projects <small id="count" aria-live="polite"></small></legend>
<div class="projects">${options}</div></fieldset>
<label><input type="checkbox" name="future" value="yes">Share all current and future projects</label>
<p>For 90 days this app can read spend, campaign performance and source health for current and future assigned accounts. It cannot change ads or spend money.</p>
${diagnostics ? '<label><input type="checkbox" name="diagnostics" value="yes"> Share X pixel and conversion diagnostics for all selected projects, including future projects if enabled above.</label>' : ''}
<small>Revoke anytime in Projects → API &amp; MCP.</small>
<p role="alert"></p><button disabled>Allow read access</button><a href="/projects">Cancel</a></form></main>
<script nonce="${nonce}">
const form=document.querySelector('form'), button=form.querySelector('button');
const choices=Array.from(form.querySelectorAll('.projects input')),future=form.elements.future;
function update(){
  const n=choices.filter(box=>box.checked).length;
  document.getElementById('count').textContent=n+' of '+choices.length+' selected';
  button.disabled=n===0;
}
form.onchange=event=>{
  if(event.target===future && future.checked) choices.forEach(box=>box.checked=true);
  if(choices.some(box=>!box.checked)) future.checked=false;
  update();
};
update();
form.onsubmit=async event=>{
  event.preventDefault();
  button.disabled=true;
  try {
    const response=await fetch(location.href,{method:'POST',body:new URLSearchParams(new FormData(form)),redirect:'error'});
    const result=await response.json();
    if(response.ok && result.location){location.replace(result.location);return}
    form.querySelector('p[role]').textContent=result.error || 'Restart the connection from your AI app.';
  } catch {
    form.querySelector('p[role]').textContent='Check your sign-in and restart the connection from your AI app.';
  }
};
</script></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

function validTicket(ticket: string, now: number) {
  const values: unknown = JSON.parse(ticket);
  return Array.isArray(values) && typeof values[0] === 'number' && values[0] > now;
}

export async function consent(request: Request, ctx: AppContext, nonce: string) {
  const { env, identity } = ctx;
  const url = new URL(request.url);
  const origin = publicOrigin(env.PUBLIC_ORIGIN);
  if (!origin || url.origin !== origin || env.MCP_OAUTH !== 'enabled')
    return apiError('Enable MCP OAuth before connecting.', 404);
  if (request.method === 'POST') {
    const blocked = rejectCrossOrigin(request, env);
    if (blocked) return blocked;
  } else if (request.method !== 'GET') return methodNotAllowed('GET, POST');
  const current = await session(ctx);
  if (current instanceof Response) return current;
  if (current.membership?.role !== 'admin' || !adminEmails(env)?.has(identity.email))
    return apiError('Ask a workspace admin to connect this app.', 403);
  const {
    db,
    membership: { workspaceId },
  } = current;
  const key = await importTokenKey(env.TOKEN_ENCRYPTION_KEY);
  if (!key) return apiError('Configure the token encryption key and retry.', 503);
  const params = url.searchParams;
  const client = params.get('client_id') ?? '';
  const uri = params.get('redirect_uri') ?? '';
  const challenge = params.get('code_challenge') ?? '';
  const state = params.get('state');
  if (
    url.search.length > 12000 ||
    !unique(params) ||
    params.get('response_type') !== 'code' ||
    params.get('resource') !== origin + '/mcp' ||
    (params.has('scope') && params.get('scope') !== scope) ||
    params.get('code_challenge_method') !== 'S256' ||
    !/^[a-zA-Z0-9_-]{43}$/.test(challenge) ||
    !(await registered(key, origin, client, uri))
  )
    return apiError('Restart OAuth with the registered callback, MCP resource and S256 PKCE.', 400);
  const projects = await listProjects(db, workspaceId);
  if (!projects.length) return apiError('Create a project in OpenADS before connecting.', 409);
  const accounts = await listWorkspaceAccounts(db, workspaceId);
  const canDelegate = await ownsX(env, db, workspaceId, identity.email);
  const context =
    'mcp-projects-v2:' +
    (await sha256(
      JSON.stringify([
        url.href,
        identity.email,
        workspaceId,
        projects,
        accounts.map((a) => [a.id, a.projectId, a.selected, a.eligible]),
        canDelegate,
      ]),
    ));
  const now = ctx.now();
  if (request.method === 'GET') {
    const proof = await seal(key, JSON.stringify([now + 600000, randomToken()]), context);
    const options = projects
      .map((p) => {
        const count = accounts.filter((a) => a.projectId === p.id && a.selected && a.eligible).length;
        return `<label><input type="checkbox" name="project.${escapeHtml(p.id)}" value="yes"><span>${escapeHtml(p.name)}</span><small>${count} account${count === 1 ? '' : 's'}</small></label>`;
      })
      .join('');
    return page(nonce, uri, options, proof.ciphertext, canDelegate);
  }
  const input = await form(request);
  const selected = projects.filter((p) => input?.get('project.' + p.id) === 'yes').map((p) => p.id);
  const future = input?.get('future') === 'yes';
  const proof = input?.get('proof') ?? '';
  const diagnostics = input?.get('diagnostics') === 'yes';
  const ticket = await open(key, { keyId: key.id, ciphertext: proof }, context).catch(() => null);
  if (
    !ticket ||
    !validTicket(ticket, now) ||
    !input ||
    !selected.length ||
    input.size !== 1 + selected.length + Number(future) + Number(diagnostics) ||
    (future && selected.length !== projects.length) ||
    (diagnostics && !canDelegate)
  )
    return apiError('Access changed or the request expired. Restart from your AI app.', 403);
  const code = randomToken();
  const destination = new URL(uri);
  const id = crypto.randomUUID();
  const [result] = await db.batch([
    db
      .prepare(
        `INSERT INTO report_grant
    (id,workspace_id,project_id,client_id,label,expires,mcp,x_owner,oauth_admin,oauth_client,oauth_code,code_deadline,all_projects)
    VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?) ON CONFLICT(client_id) DO NOTHING`,
      )
      .bind(
        id,
        workspaceId,
        selected[0],
        'oauth:' + (await sha256(ticket)),
        destination.host,
        now + 90 * 86400000,
        diagnostics ? identity.email : null,
        identity.email,
        await sha256(JSON.stringify([origin, client])),
        await codeHash(code, client, uri, challenge),
        now + 120000,
        Number(future),
      ),
    db
      .prepare(
        `INSERT INTO mcp_project(workspace_id,grant_id,project_id)
      SELECT g.workspace_id,g.id,j.value FROM report_grant g,json_each(?) j
      WHERE g.id=? AND g.all_projects=0`,
      )
      .bind(JSON.stringify(selected.slice(1)), id),
  ]);
  if (!result.meta.changes)
    return apiError('This request was already approved. Restart from your AI app.', 409);
  destination.searchParams.set('code', code);
  if (state !== null) destination.searchParams.set('state', state);
  destination.searchParams.set('iss', origin);
  return json({ location: destination.href });
}
