import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
export function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (err, hash) => (err ? reject(err) : resolve(hash)),
    ),
  );
}
export async function encodePassword(password: string) {
  const salt = randomBytes(16);
  return (
    salt.toString("hex") + ":" + (await derive(password, salt)).toString("hex")
  );
}
export async function verifyPassword(password: string, record: string) {
  const [salt, hash] = record.split(":");
  return timingSafeEqual(
    await derive(password, Buffer.from(salt, "hex")),
    Buffer.from(hash, "hex"),
  );
}
