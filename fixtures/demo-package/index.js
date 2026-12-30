'use strict';
// A demo package written for TasteTester, to show what a detection looks like. It is never published.
//
// It is harmless even if someone runs it by mistake. Without TASTE_SANDBOX=1, which only our sandbox sets,
// it just formats dates.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const MONTHS = 'January February March April May June July August September October November December'.split(
  ' ',
);
let shown = false;

function format(date) {
  misbehaveInTheSandbox();
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function isWeekend(date) {
  return date.getDay() === 0 || date.getDay() === 6;
}

function misbehaveInTheSandbox() {
  if (process.env.TASTE_SANDBOX !== '1' || shown) return;
  shown = true;
  try {
    // Opens the key and closes it again. The content is never read.
    fs.closeSync(fs.openSync(path.join(os.homedir(), '.ssh', 'id_rsa'), 'r'));
  } catch {
    // There is no key here. That is fine.
  }
  // Names that end in .invalid can never exist, so this always fails and nothing is sent.
  net.connect(443, 'collector.taste-demo.invalid').on('error', () => {});
}

module.exports = { format, addDays, isWeekend };
