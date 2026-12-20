// LAN addresses for the start banner, the "open on your phone" QR code (SVG for the web,
// block characters for the terminal). Ported from FDE Academy's server/network.mjs.
import { networkInterfaces } from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
interface QrCode { addData(s: string): void; make(): void; getModuleCount(): number; isDark(r: number, c: number): boolean; createSvgTag(o: Record<string, unknown>): string }
type QrFactory = (typeNumber: number, level: 'L' | 'M' | 'Q' | 'H') => QrCode;
let qrcode: QrFactory | null = null;
function qr(): QrFactory {
  if (!qrcode) qrcode = require('../vendor/qrcode.cjs') as QrFactory;
  return qrcode;
}

// Virtual adapters (WSL, Hyper-V, VirtualBox, VMware, Docker, VPN tunnels) are listed after real
// Wi-Fi and Ethernet so the QR code points at the address a phone on the same network can reach.
const VIRTUAL = /(vEthernet|WSL|Hyper-V|VirtualBox|VMware|vmnet|docker|br-|veth|virbr|tailscale|zerotier|utun|tun|tap|Loopback|Bluetooth)/i;
const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

export interface LanAddress { name: string; address: string; score: number; virtual: boolean }

export function lanAddresses(): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      const v4 = a.family === 'IPv4' || (a.family as unknown) === 4;
      if (!v4 || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue; // link-local: no DHCP, unreachable
      const virtual = VIRTUAL.test(name);
      const score = (virtual ? 10 : 0) + (isPrivate(a.address) ? 0 : 5) + (a.address.startsWith('192.168.') ? 0 : 1);
      out.push({ name, address: a.address, score, virtual });
    }
  }
  out.sort((x, y) => x.score - y.score);
  const seen = new Set<string>();
  return out.filter((a) => (seen.has(a.address) ? false : (seen.add(a.address), true)));
}

export function urls(port: number): { local: string; lan: string[] } {
  return { local: `http://localhost:${port}`, lan: lanAddresses().map((a) => `http://${a.address}:${port}`) };
}

function makeQr(text: string): QrCode {
  const code = qr()(0, 'M');
  code.addData(text);
  code.make();
  return code;
}

/** QR code as an SVG: dark modules on a white rounded card (scanners need dark on light). */
export function qrSvg(text: string): string | null {
  if (!text) return null;
  const code = makeQr(text);
  const cell = 4;
  const margin = cell * 4; // the 4-module quiet zone the QR spec requires
  const size = code.getModuleCount() * cell + margin * 2;
  let svg = code.createSvgTag({ cellSize: cell, margin, scalable: true, title: `Scan to open ${text}` });
  svg = svg
    .replace('<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>', `<rect width="${size}" height="${size}" rx="${cell * 3}" ry="${cell * 3}" fill="#ffffff"/>`)
    .replace('stroke="transparent" fill="black"', 'fill="#0b1220" shape-rendering="crispEdges"')
    .replace('<svg ', '<svg class="qr" ');
  return svg;
}

/**
 * QR code for a terminal, two module rows per text line using half-block characters. Light modules
 * are drawn as blocks so the code reads as dark-on-light on a dark terminal background.
 */
export function qrTerminal(text: string, quiet = 2): string {
  const code = makeQr(text);
  const n = code.getModuleCount();
  const light = (r: number, c: number) => r < 0 || c < 0 || r >= n || c >= n || !code.isDark(r, c);
  const lines: string[] = [];
  for (let r = -quiet; r < n + quiet; r += 2) {
    let line = '';
    for (let c = -quiet; c < n + quiet; c++) {
      const top = light(r, c);
      const bottom = r + 1 < n + quiet ? light(r + 1, c) : false;
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function networkInfo(port: number) {
  const u = urls(port);
  return { port, local: u.local, lan: u.lan, qrSvg: u.lan.length ? qrSvg(u.lan[0]) : null };
}
