// The night's diary: a line a person can read, and the same event as JSON for the report.
import fs from 'node:fs/promises';
import path from 'node:path';
import { cfg as defaultCfg } from './config.mjs';

const STEP_WIDTH = 9;

const two = (n) => String(n).padStart(2, '0');

function localStamp(date) {
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  const time = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  return `${day} ${time}`;
}

// One event is one line, so a line break inside the text would break the diary.
function oneLine(text) {
  return String(text ?? '').replaceAll(/\s*\n\s*/g, ' ');
}

function diaryLine(date, step, text) {
  return `${localStamp(date)}  ${String(step).padEnd(STEP_WIDTH)} ${oneLine(text)}\n`;
}

export async function logStep({ step, hour, page, text, data }, deps = {}) {
  const config = deps.cfg ?? defaultCfg;
  const date = (deps.now ?? (() => new Date()))();
  const event = { at: date.toISOString(), pid: deps.pid ?? process.pid, step, hour, page, text, data };

  await fs.mkdir(path.dirname(config.logFile), { recursive: true });
  await fs.mkdir(path.dirname(config.eventsFile), { recursive: true });
  await fs.appendFile(config.logFile, diaryLine(date, step, text));
  await fs.appendFile(config.eventsFile, `${JSON.stringify(event)}\n`);
  (deps.print ?? console.log)(diaryLine(date, step, text).trimEnd());
  return event;
}

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    // The crew can be killed in the middle of a write; the broken line is simply lost.
    return null;
  }
}

async function readText(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

export async function readEvents(deps = {}) {
  const config = deps.cfg ?? defaultCfg;
  const text = await readText(config.eventsFile);
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseLine)
    .filter((event) => event !== null);
}
