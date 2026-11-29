"use strict";
// Uses the WebAuthn JSON helpers (parse*OptionsFromJSON / toJSON) built into WebKit.
const ctx = document.getElementById("auth").dataset;
const status = (t) => { document.getElementById("status").textContent = t; };

async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : "{}" });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

document.getElementById("register").addEventListener("click", async () => {
  try {
    status("Creating passkey…");
    const { ceremony, options } = await post("/auth/passkey/register/begin");
    const cred = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options.publicKey) });
    await post("/auth/passkey/register/finish?ceremony=" + encodeURIComponent(ceremony), cred.toJSON());
    status("Passkey created. Now sign in.");
  } catch (e) { status("Passkey creation failed: " + e.message); }
});

document.getElementById("login").addEventListener("click", async () => {
  try {
    status("Signing in…");
    const { ceremony, options } = await post("/auth/passkey/login/begin");
    const cred = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey) });
    const q = new URLSearchParams({ ceremony, client_id: ctx.clientId, redirect_uri: ctx.redirectUri,
      code_challenge: ctx.challenge, code_challenge_method: ctx.method, state: ctx.state });
    const { redirect } = await post("/auth/passkey/login/finish?" + q, cred.toJSON());
    status("Signed in. Returning to the app…");
    window.location.assign(redirect);
  } catch (e) { status("Sign-in failed: " + e.message); }
});
