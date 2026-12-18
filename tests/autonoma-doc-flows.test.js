/**
 * autonoma-doc-flows.test.js
 * ═══════════════════════════════════════════════════════════════════════
 * Guards the guided CSV document flows in Autonoma (Execute Now / Schedule /
 * Recurring / Payroll):
 *
 *   · each flow has its own handler (exposed on window for inline onclick)
 *   · Schedule offers the time submenu + a confirmation step
 *   · Recurring exposes only executor-supported frequencies (hourly/30-min are
 *     explicitly marked unsupported — no simulated recurrence)
 *   · Execute Now / Payroll review recipients and highlight duplicates
 *   · duplicate/invalid detection + double-click guard + status confirmation
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const view=fs.readFileSync(path.join(root,'shared','agentDocumentView.js'),'utf8');
const handoff=fs.readFileSync(path.join(root,'shared','agentDocumentBatch.js'),'utf8');
const intelSrc = fs.readFileSync(path.join(root, 'shared', 'autonomaDocumentIntelligence.js'), 'utf8');

function loadIntel() {
  const w = {};
  new Function('window', fs.readFileSync(path.join(root,'shared','agentFinance.js'),'utf8'))(w);
  new Function('window', intelSrc).call(null, w);
  return w.AutonomaDocIntel;
}

describe('Autonoma doc flows — handlers exposed', () => {
  it('exposes Execute Now / Schedule / Recurring / Payroll flow entry points', () => {
    expect(html).toContain('function autDocFlowExecute()');
    expect(html).toContain('function autDocFlowSchedule()');
    expect(html).toContain('function autDocFlowRecurring()');
    expect(html).toContain('function autDocFlowPayroll()');
  });

  it('exposes the window.* action handlers for inline onclick', () => {
    expect(html).toContain('window.autDocFlowExecuteDo = function');
    expect(html).toContain('window.autDocFlowSchedulePick = function');
    expect(html).toContain('window.autDocFlowScheduleCustomConfirm = function');
    expect(html).toContain('window.autDocFlowScheduleDo = function');
    expect(html).toContain('window.autDocFlowRecurringPick = function');
    expect(html).toContain('window.autDocFlowRecurringConfirm = function');
    expect(html).toContain('window.autDocFlowRecurringDo = function');
  });
});

describe('Schedule flow — time submenu + confirmation', () => {
  it('offers the time submenu options', () => {
    expect(html).toContain("label:'Execute Now'");
    expect(html).toContain("label:'In 30 minutes'");
    expect(html).toContain("label:'In 1 hour'");
    expect(html).toContain("label:'In 1 day'");
    expect(html).toContain("label:'Custom date and time'");
  });

  it('shows a predicted date/time and a confirm step', () => {
    const fn = html.slice(html.indexOf('function autDocFlowScheduleConfirm('), html.indexOf('window.autDocFlowScheduleDo'));
    expect(fn).toContain('Scheduled for');
    expect(fn).toContain('Confirm and Schedule');
  });

  it('requires confirmation before scheduling (ScheduleEngine.create in Do)', () => {
    const fn = html.slice(html.indexOf('function autDocScheduleAll('), html.indexOf('// Old guided links'));
    expect(fn).toContain('ScheduleEngine.create({');
    expect(fn).toContain('nextRun: nextRunIso');
  });
});

describe('Recurring flow — supported frequencies only', () => {
  it('exposes supported frequencies (daily/weekly/biweekly/monthly)', () => {
    expect(html).toContain("{ key:'daily', label:'Daily', supported:true }");
    expect(html).toContain("{ key:'weekly', label:'Weekly', supported:true }");
    expect(html).toContain("{ key:'biweekly', label:'Bi-weekly', supported:true }");
    expect(html).toContain("{ key:'monthly', label:'Monthly', supported:true }");
  });

  it('marks hourly / every-30-min as unsupported (no simulated recurrence)', () => {
    expect(html).toContain("{ key:'hourly', label:'Hourly', supported:false }");
    expect(html).toContain("{ key:'m30', label:'Every 30 min', supported:false }");
  });

  it('schedules with freq + maxEx via the real executor', () => {
    const fn = html.slice(html.indexOf('window.autDocFlowRecurringDo = function'), html.indexOf('// ── Payroll ──'));
    expect(fn).toContain('autDocScheduleAll(freq, firstIso, maxEx)');
  });
});

describe('Execute Now / Payroll — review + duplicates + guard', () => {
  it('Execute Now reviews count/total/network/recipients before confirming', () => {
    expect(view).toContain("R.row('Payments',n");
    expect(view).toContain('Totals by network');
    expect(view).toContain('rowsHTML(t.rows,[],t.gas)');
    expect(view).toContain("button('confirm','Confirm and Schedule'");
    expect(view).toContain("button('back','Back'");
  });

  it('Payroll reviews recipients and routes to Pay Now / Schedule / Recurring', () => {
    const fn = html.slice(html.indexOf('function autDocFlowPayroll()'), html.indexOf('window.autDocExecute = function'));
    expect(fn).toContain('Recipients');
    expect(fn).toContain("label:'Pay Now'");
    expect(fn).toContain("label:'Schedule'");
    expect(fn).toContain("label:'Recurring'");
  });

  it('detects duplicate addresses (highlight) + double-click guard', () => {
    expect(html).toContain('function autDocDuplicateIdx()');
    expect(html).toContain('var autDocBusy = false');
    expect(html).toContain('if (autDocBusy) return;');
  });

  it('both Execute Now links use Schedule with reviewed individual Circle ownership', () => {
    expect(html).not.toContain('function autDocDispatchAll(');
    expect(view).not.toMatch(/submitIntent|runDocumentBatch|AgentScheduleExecutor\.start|tickNow|B\.commit/);
    expect(view).toContain('await B.schedule(');
    expect(handoff).toContain('agentAddress:t.owner.address');
    expect(handoff).toContain("shortcut('now',t.cal.zone,confirmedAt)");
  });
});

describe('AutonomaDocIntel — CSV validation', () => {
  const Intel = loadIntel();

  it('detects duplicate addresses', () => {
    const A = '0x' + '11'.repeat(20);
    const csv = 'address,amount,token\n' + A + ',100,USDC\n' + A + ',50,USDC\n';
    const r = Intel.parseCSV(csv);
    expect(r.rows.length).toBe(2); // both valid rows present
    expect(r.errors.some((e) => /duplicate/i.test(e))).toBe(true);
  });

  it('skips invalid addresses (blocked from execution)', () => {
    const B = '0x' + '22'.repeat(20);
    const csv = 'address,amount,token\nnot-an-address,100,USDC\n' + B + ',50,USDC\n';
    const r = Intel.parseCSV(csv);
    expect(r.rows.length).toBe(1); // invalid row excluded
    expect(r.rows[0].address.toLowerCase()).toBe(B);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it('skips rows with an invalid amount', () => {
    const B = '0x' + '22'.repeat(20);
    const csv = 'address,amount,token\n' + B + ',abc,USDC\n' + B + ',50,USDC\n';
    const r = Intel.parseCSV(csv);
    expect(r.rows.length).toBeLessThanOrEqual(1);
  });

  it('parseFile returns a success result with summary + rows', () => {
    const B = '0x' + '22'.repeat(20);
    const csv = 'address,amount,token\n' + B + ',100,USDC\n';
    const r = Intel.parseFile('test.csv', csv, false, '');
    expect(r.success).toBe(true);
    expect(r.rows.length).toBe(1);
    expect(r.summary.totalPayments).toBe(1);
  });

  it('parses multiple tokens and networks (no single-network assumption)', () => {
    const A = '0x' + '11'.repeat(20);
    const B = '0x' + '22'.repeat(20);
    const csv = 'address,amount,token,chain\n' + A + ',100,USDC,Arc_Mainnet\n' + B + ',50,EURC,Base\n';
    const r = Intel.parseFile('t.csv', csv, false, '');
    expect(r.success).toBe(true);
    expect(r.rows.length).toBe(2);
    expect(r.summary.tokenSummary.length).toBe(2); // USDC + EURC
    expect(r.rows[0]._chain).toBe('Arc_Mainnet');
    expect(r.rows[1]._chain).toBe('Base');
  });
});

describe('Execute Now — duplicate blocking + real states', () => {
  it('warns about repeated addresses, supports removal and keeps distinct legitimate rows', () => {
    expect(view).toContain('Repeated address.');
    expect(view).toContain("button('remove','Remove')");
    expect(handoff).toContain('digest([source,line])');
  });
  it('requires a real click and a reviewed confirmation', () => {
    expect(view).toContain('!event.isTrusted');
    expect(view).toContain("!node||!review||mode!=='confirm'||review.issue");
    expect(handoff).toContain('requireThat(live()&&seen?.seal&&!seen.issue');
  });
  it('counts only persisted records and separates duplicates', () => {
    expect(handoff).toContain('persist(record,true);');
    expect(handoff).toContain('const saved=current(s.id)');
    expect(handoff).toContain('result.skipped=records.filter');
  });
  it('reports scheduled, failed and skipped separately without claiming payment', () => {
    for(const k of ['Created','Failed','Skipped'])expect(view).toContain("R.row('"+k+"',done.");
    expect(view).toContain("done.created>0&&!done.failed&&!done.skipped");
    expect(view).toContain("Payments scheduled.");
  });
});

describe('Schedule / Recurring — idempotency + partial results', () => {
  it('schedules with a deterministic id (no duplicate on retry)', () => {
    const fn = html.slice(html.indexOf('function autDocScheduleAll('), html.indexOf('// Old guided links'));
    expect(fn).toContain("var id = 'SCH_DOC_' + _autDocHash(");
    expect(fn).toContain('ScheduleEngine.getById(id)');
  });

  it('reports created / failed / skipped distinctly', () => {
    expect(html).toContain("R.row('Created', res.created");
    expect(html).toContain("R.row('Failed', res.failed");
    expect(html).toContain("R.row('Skipped', res.skipped");
  });

  it('validates a future first-run time', () => {
    const fn = html.slice(html.indexOf('window.autDocFlowRecurringConfirm = function'), html.indexOf('window.autDocFlowRecurringDo'));
    expect(fn).toContain('<= Date.now()');
  });
});

describe('Totals separated by token and network', () => {
  it('computes token + network totals', () => {
    expect(html).toContain('function autDocTokenTotals()');
    expect(html).toContain('function autDocNetworkTotals()');
    expect(html).toContain('function autDocTotalsSection()');
  });

  it('renders totals-by-network (no single-network assumption)', () => {
    const fn = html.slice(html.indexOf('function autDocTotalsSection()'), html.indexOf('// Duplicate address detection'));
    expect(fn).toContain("R.section('Totals by network')");
  });
});

// Evaluate the inline date helpers to test their real logic.
function loadDateHelpers() {
  const start = html.indexOf('function autDocPad(');
  const end = html.indexOf('function autDocRecipientsHtml(', start);
  const block = html.slice(start, end);
  const fn = new Function(block + '\nreturn { pad: autDocPad, fmt: autDocFormatDT, parse: autDocParseDT, isoToDisplay: autDocIsoToDisplay };');
  return fn();
}

describe('Schedule date/time — reuses the EnglishDatePicker (MM/DD/YYYY HH:mm)', () => {
  it('custom date uses the shared eldp picker (calendar + time dropdown), not a text field', () => {
    const fn = html.slice(html.indexOf('function autDocFlowSchedule()'), html.indexOf('window.autDocExecute = function'));
    expect(fn).toContain('id="autdoc-custom-dt"');
    expect(fn).toContain('data-eldp="datetime"');
    expect(fn).toContain('readonly');
    expect(fn).toContain('placeholder="MM/DD/YYYY HH:mm"');
    expect(fn).not.toContain('type="datetime-local"');
  });

  it('refreshes the shared picker after rendering the injected input', () => {
    const fn = html.slice(html.indexOf('window.autDocFlowSchedulePick = function'), html.indexOf('window.autDocFlowScheduleCustomConfirm'));
    expect(fn).toContain('EnglishDatePicker.refresh');
  });

  it('converts the picked wall-time to UTC ISO via parseDateTimeAsUTC (no manual typing)', () => {
    const fn = html.slice(html.indexOf('window.autDocFlowScheduleCustomConfirm'), html.indexOf('function autDocFlowScheduleConfirm'));
    expect(fn).toContain('parseDateTimeAsUTC(iso)');
    expect(fn).toContain('is in the past');
    expect(fn).not.toContain('autDocParseDT(');
  });

  it('defines the ISO→display helper (wall-time, no timezone shift)', () => {
    expect(html).toContain('function autDocIsoToDisplay(');
  });

  it('preserves the custom ISO value across Back/Continue', () => {
    const fn = html.slice(html.indexOf('function autDocFlowSchedule()'), html.indexOf('function autDocFlowScheduleConfirm'));
    expect(fn).toContain('customIso:(autDocFlow && autDocFlow.customIso)');
  });

  it('preserves the recurring first-run value across Back/Continue', () => {
    const fn = html.slice(html.indexOf('function autDocFlowRecurring()'), html.indexOf('window.autDocFlowRecurringConfirm'));
    expect(fn).toContain('firstVal:(autDocFlow && autDocFlow.firstVal)');
  });
});

describe('autDocFormatDT / autDocParseDT / autDocIsoToDisplay — date logic', () => {
  const H = loadDateHelpers();

  it('formats a date as MM/DD/YYYY HH:MM (24h)', () => {
    expect(H.fmt(new Date(2026, 9, 20, 14, 30))).toBe('10/20/2026 14:30');
    expect(H.fmt(new Date(2026, 0, 5, 9, 5))).toBe('01/05/2026 09:05');
  });

  it('reformats an eldp ISO to MM/DD/YYYY HH:mm (no timezone shift)', () => {
    expect(H.isoToDisplay('2026-10-20T14:30')).toBe('10/20/2026 14:30');
    expect(H.isoToDisplay('2026-01-05T09:05')).toBe('01/05/2026 09:05');
    expect(H.isoToDisplay('')).toBe('');
  });

  it('parses MM/DD/YYYY HH:MM and round-trips', () => {
    const d = H.parse('10/20/2026 14:30');
    expect(d).toBeTruthy();
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(9);   // Oct
    expect(d.getDate()).toBe(20);
    expect(d.getHours()).toBe(14);
    expect(d.getMinutes()).toBe(30);
    expect(H.fmt(d)).toBe('10/20/2026 14:30');
  });

  it('rejects a non-existent date (Feb 30)', () => {
    expect(H.parse('02/30/2026 10:00')).toBeNull();
  });

  it('rejects empty / malformed input', () => {
    expect(H.parse('')).toBeNull();
    expect(H.parse('not-a-date')).toBeNull();
    expect(H.parse('10/20/2026')).toBeNull(); // missing time
    expect(H.parse('13/20/2026 10:00')).toBeNull(); // month 13
    expect(H.parse('10/20/2026 25:00')).toBeNull(); // hour 25
  });

  it('parses in local time (timezone-respecting, no UTC shift)', () => {
    const d = H.parse('10/20/2026 14:30');
    expect(d.getHours()).toBe(14);
    expect(d.getMinutes()).toBe(30);
  });
});
