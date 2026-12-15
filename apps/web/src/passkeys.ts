import { api, check, data } from "./api.ts";

export function supportsPasskeys() {
  return typeof PublicKeyCredential !== "undefined" &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function" &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" &&
    typeof PublicKeyCredential.prototype.toJSON === "function";
}

export async function passkeyLogin() {
  const { ceremony, options } = data(await api.POST("/auth/passkey/options"));
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey as PublicKeyCredentialRequestOptionsJSON);
  const credential = await navigator.credentials.get({ publicKey });
  if (!(credential instanceof PublicKeyCredential)) throw new DOMException("No credential.", "NotAllowedError");
  check(await api.POST("/auth/passkey", { body: { ceremony, credential: credentialJSON(credential) } }));
}

export async function registerPasskey(name: string) {
  const { ceremony, options } = data(await api.POST("/me/passkeys/options"));
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options.publicKey as PublicKeyCredentialCreationOptionsJSON);
  let credential;
  try {
    credential = await navigator.credentials.create({ publicKey });
  } catch (error) {
    // The server lists the account's passkeys as excluded, so an authenticator that holds one refuses (A02-1).
    if (error instanceof DOMException && error.name === "InvalidStateError") {
      throw new Error("This device or security key already has a passkey for your account. Use another one, or remove the old passkey first.", { cause: error });
    }
    throw error;
  }
  if (!(credential instanceof PublicKeyCredential)) throw new DOMException("No credential.", "NotAllowedError");
  check(await api.POST("/me/passkeys", { body: { ceremony, name, credential: credentialJSON(credential) } }));
}

function credentialJSON(credential: PublicKeyCredential): Record<string, unknown> {
  const serialized: unknown = credential.toJSON();
  if (typeof serialized !== "object" || serialized === null) throw new Error("Invalid passkey response.");
  return serialized as Record<string, unknown>;
}
