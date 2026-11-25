// A throwaway mail server for the email tests: SSL from the start (like port 465) or plain with STARTTLS (like 587),
// and it can refuse the sign-in, the sender or the recipient the way real servers do. It keeps what it receives.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

/** A one-day certificate for 127.0.0.1 and localhost, made with openssl (null when openssl isn't installed). */
export function testCertificate(): { key: string; cert: string } | null {
  const dir = mkdtempSync(join(tmpdir(), "puriflow-smtp-"));
  try {
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
      { stdio: "ignore" },
    );
    return { key: readFileSync(join(dir, "key.pem"), "utf8"), cert: readFileSync(join(dir, "cert.pem"), "utf8") };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type FakeSmtpOptions = {
  /** SSL/TLS from the first byte (port 465 style) */
  tlsFromStart?: boolean;
  /** offer STARTTLS (port 587 style) */
  startTls?: boolean;
  key?: string;
  cert?: string;
  refuseLogin?: boolean;
  refuseFrom?: boolean;
  refuseRcpt?: boolean;
  /** wait this long before greeting each connection */
  delayMs?: number;
};
export type FakeMessage = { user: string; from: string; to: string[]; data: string };

export async function fakeSmtp(o: FakeSmtpOptions) {
  const messages: FakeMessage[] = [];
  const sockets = new Set<net.Socket>();

  const serve = (sock: net.Socket, secured: boolean, greet: boolean) => {
    let buf = "";
    let inData = false;
    let data = "";
    let user = "";
    let loginStep: "" | "user" | "pass" = "";
    let from = "";
    let to: string[] = [];
    const w = (l: string) => sock.write(l + "\r\n");
    const onLine = (line: string) => {
      if (inData) {
        if (line === ".") {
          inData = false;
          messages.push({ user, from, to, data });
          data = "";
          w("250 2.0.0 OK queued as FAKE1");
        } else data += line + "\n";
        return;
      }
      if (loginStep === "user") {
        user = Buffer.from(line, "base64").toString();
        loginStep = "pass";
        return w("334 UGFzc3dvcmQ6");
      }
      if (loginStep === "pass") {
        loginStep = "";
        return w(o.refuseLogin ? `535 5.7.8 Error: authentication failed for ${user}` : "235 2.7.0 Authentication successful");
      }
      const u = line.toUpperCase();
      if (u.startsWith("EHLO") || u.startsWith("HELO")) {
        w("250-fake.localhost");
        if (o.startTls && !secured) w("250-STARTTLS");
        w("250-AUTH PLAIN LOGIN");
        return w("250 8BITMIME");
      }
      if (u === "STARTTLS" && !(o.startTls && !secured)) return w("454 4.7.0 TLS not available");
      if (u === "STARTTLS") {
        w("220 2.0.0 Ready to start TLS");
        sock.removeAllListeners("data");
        const t = new tls.TLSSocket(sock, { isServer: true, key: o.key, cert: o.cert });
        t.on("error", () => {});
        return serve(t, true, false);
      }
      if (u.startsWith("AUTH PLAIN")) {
        const parts = Buffer.from(line.split(" ")[2] ?? "", "base64").toString().split("\0");
        user = parts[1] ?? "";
        return w(o.refuseLogin ? `535 5.7.8 Error: authentication failed for ${user}` : "235 2.7.0 Authentication successful");
      }
      if (u.startsWith("AUTH LOGIN")) {
        loginStep = "user";
        return w("334 VXNlcm5hbWU6");
      }
      if (u.startsWith("MAIL FROM")) {
        from = /<([^>]*)>/.exec(line)?.[1] ?? "";
        return w(o.refuseFrom ? `553 5.7.1 <${from}>: Sender address rejected: not owned by ${user}` : "250 2.1.0 OK");
      }
      if (u.startsWith("RCPT TO")) {
        const r = /<([^>]*)>/.exec(line)?.[1] ?? "";
        if (o.refuseRcpt) return w(`550 5.1.1 <${r}>: Recipient address rejected: User unknown`);
        to.push(r);
        return w("250 2.1.5 OK");
      }
      if (u === "DATA") {
        inData = true;
        return w("354 End data with <CR><LF>.<CR><LF>");
      }
      if (u === "RSET") {
        from = "";
        to = [];
        return w("250 2.0.0 OK");
      }
      if (u === "QUIT") {
        w("221 2.0.0 Bye");
        return sock.end();
      }
      w("502 5.5.2 Error: command not recognized");
    };
    sock.on("data", (d) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        onLine(line);
      }
    });
    if (greet) setTimeout(() => w("220 fake.localhost ESMTP"), o.delayMs ?? 0);
  };

  const onConnection = (sock: net.Socket, secured: boolean) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {});
    serve(sock, secured, true);
  };
  const server = o.tlsFromStart
    ? tls.createServer({ key: o.key, cert: o.cert }, (s) => onConnection(s, true))
    : net.createServer((s) => onConnection(s, false));
  server.on("tlsClientError", () => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    messages,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** A port nothing listens on (taken and given back straight away). */
export async function closedPort() {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
