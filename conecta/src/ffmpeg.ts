// Audio conversions through ffmpeg (installed in the Docker image):
// WhatsApp voice notes are OGG/Opus, which Safari cannot play, so the
// CRM asks for MP3 on download; and a voice note we send must be
// OGG/Opus or WhatsApp shows it as a file.

import { spawn } from 'node:child_process'

function run(input: Buffer, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', ...args, 'pipe:1'])
    const out: Buffer[] = []
    const err: Buffer[] = []
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => err.push(d))
    p.on('error', reject)
    p.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out))
      else reject(new Error(`ffmpeg ${code}: ${Buffer.concat(err).toString().slice(0, 300)}`))
    })
    p.stdin.on('error', () => {})
    p.stdin.end(input)
  })
}

export const paraMp3 = (audio: Buffer) => run(audio, ['-vn', '-ac', '1', '-b:a', '64k', '-f', 'mp3'])
export const paraOggOpus = (audio: Buffer) =>
  run(audio, ['-vn', '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg'])
