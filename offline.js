/* Offline use of the board. No AI, no libraries. The board page calls read and write as it always does; this keeps a copy of the tabs on the phone,
   answers from it when there is no connection, keeps the changes, and sends them later. A change is never laid over someone else's newer one:
   each waiting change remembers what the cells said before, and if they say something else by then, it is held and the person is asked.
   send(body) posts to the board's script and resolves with its answer; it rejects only when the script can't be reached. db = {get(k), set(k,v)}
   With "instant" (the page asks for it, INSTANT in app.html) every change is kept here first, the page is told it is done, and it is sent right after, in the background.
   Two locks: the send lock covers talking to the board, the line lock covers changing what waits, and is never held over the network, so a tap doesn't wait for a send */
(function(root){
"use strict";
const GIDS = {Projects:1236865018, Steps:1605035102, Items:321460772, "Step history":1912075088, "Work calendar":1690918207, "Time off":103165555, Baselines:1203500066, Lists:900001, "List items":900002, "Baby log":900008};
/* the columns that say which row is which. A tab that isn't named here: the whole row */
const KEYCOLS = {Projects:[0], Steps:[0,2], Items:[0,2], "Work calendar":[0,9], Lists:[0], "List items":[2], "Baby log":[0]};
/* the columns the script checks to see a row is still the one the page meant (writeFor_ in Code.gs has the same) */
const WHICH = {Projects:[0], Steps:[0,2], Items:[0,2], Lists:[0], "List items":[2], "Step history":[2,3,9], Baselines:[0,3], "Baby log":[0]};
const s = v => String(v===undefined||v===null ? "" : v).replace(/\r\n?/g,"\n").trim();
const same = (a,b) => s(a)===s(b) || (s(a)!=="" && s(b)!=="" && !isNaN(Number(a)) && Number(a)===Number(b));
/* columns the Sheet works out itself (a formula in the first rows): sent empty, read back filled in, so they say nothing about whether two rows are the same (writeFor_ in Code.gs has the same) */
const WORKED = {Steps:[1], Items:[1], "List items":[1], "Step history":[7]}, worked = (t,c) => (WORKED[t]||[]).includes(c);
const sameRow = (t,a,b) => { for(let i=0; i<Math.max(a.length,b.length); i++) if(!worked(t,i) && !same(a[i],b[i])) return false; return true; };
const rowKey = (tab,row) => { const all = row.map((x,i) => worked(tab,i) ? "" : s(x)); while(all.length && !all[all.length-1]) all.pop(); return JSON.stringify(["row"].concat(all)); };
const keyOf = (tab,row) => { const c = KEYCOLS[tab]; return c && c.every(i => s(row[i])) ? JSON.stringify(c.map(i => s(row[i]))) : rowKey(tab,row); };
/* a change that waited since before list lines went by their ID still names the whole row */
const isRow = (tab,row,k) => keyOf(tab,row)===k || (k.startsWith('["row",') && rowKey(tab,row)===rowKey(tab,JSON.parse(k).slice(1)));
const text = c => { const u = c && c.userEnteredValue; return !u ? "" : String(Object.values(u)[0]); };
const cellOf = v => s(v)==="" ? {} : {userEnteredValue:{stringValue:String(v)}};
const colNum = x => x.split("").reduce((n,c) => n*26+c.charCodeAt(0)-64, 0);
const range = a1 => { const m = /^'?([^'!]+)'?!([A-Z]{1,2})(\d*):([A-Z]{1,2})(\d*)$/.exec(a1); return m && {tab:m[1], c0:colNum(m[2])-1, c1:colNum(m[4]), r0:Number(m[3])||1, r1:Number(m[5])||0}; };
const trimRows = rows => { while(rows.length && !(rows[rows.length-1]||[]).some(x => s(x))) rows.pop(); return rows; };
/* what a read answered goes into the copy */
function patch(grid, r, got){
  const rows = grid[r.tab] || (grid[r.tab] = []), end = r.r1 || Math.max(rows.length, r.r0-1+got.length);
  for(let i=r.r0-1; i<end; i++){ const row = rows[i] || (rows[i] = []), from = got[i-r.r0+1]||[]; while(row.length<r.c0) row.push(""); for(let c=r.c0; c<r.c1; c++) row[c] = s(from[c-r.c0])===""  ? "" : String(from[c-r.c0]); }
  for(let i=0; i<rows.length; i++) if(!rows[i]) rows[i] = [];
  trimRows(rows);
}
const slice = (grid, r) => (grid[r.tab]||[]).slice(r.r0-1, r.r1||undefined).map(row => { const v = (row||[]).slice(r.c0, r.c1); while(v.length && !s(v[v.length-1])) v.pop(); return v; });
const setCells = (rows, i, col, vals) => { const row = rows[i] || (rows[i] = []); while(row.length<col) row.push(""); vals.forEach((v,j) => { row[col+j] = v; }); for(let k=0; k<i; k++) if(!rows[k]) rows[k] = []; };

/* On Jenea's phone the private rows sit far below the shared ones (OFFSET in Code.gs). A new row goes at the end of its own part, so that every row keeps the number the script knows it by */
const APART = 5000;
function append(rows, t, row){
  trimRows(rows);
  const steps = t==="Steps" || t==="Step history", own = steps && /-9\d{3}$/.test(s(row[2]));
  if(own) while(rows.length<=APART) rows.push([]);
  if(own || !steps || rows.length<=APART+1) return rows.push(row);
  let i = APART+1; while(i>1 && !(rows[i-1]||[]).some(x => s(x))) i--; rows[i] = row;
}

/* ---------- A change, written down so that it can be laid onto the Sheet later ---------- */
function record(grid, gids, requests){
  const name = id => Object.keys(gids).find(n => gids[n]===id), ops = [];
  for(const q of requests){
    if(q.updateCells){
      const u = q.updateCells, t = name(u.start.sheetId), rows = grid[t], i = u.start.rowIndex, col = u.start.columnIndex; if(!rows || !rows[i]) return null;
      for(const line of u.rows){ const before = rows[i].slice(), cells = line.values, vals = cells.map(text); setCells(rows, i, col, vals);
        ops.push({kind:"set", t, k:keyOf(t,before), after:keyOf(t,rows[i]), col, base:vals.map((x,j) => s(before[col+j])), vals, cells, label:label(t, before, rows[i]), ...(t==="Steps" ? {status:s(before[4]), title:s(before[3]), at:i, priv:s(before[17]), ...(col===0 ? {name:s(before[1])} : {})} : {})}); }
    }else if(q.appendCells){
      const t = name(q.appendCells.sheetId); if(!t || !grid[t]) return null;
      for(const line of q.appendCells.rows){ const row = line.values.map(text); append(grid[t], t, row.slice()); ops.push({kind:"add", t, row, cells:line.values, label:label(t, row, row)}); }
    }else if(q.deleteDimension){
      const d = q.deleteDimension.range, t = name(d.sheetId), rows = grid[t]; if(!rows || !rows[d.startIndex]) return null;
      const gone = rows.splice(d.startIndex, 1)[0]; ops.push({kind:"del", t, k:keyOf(t,gone), row:gone, label:label(t, gone, gone)});
    }else return null;
  }
  return together(ops);
}
/* the answer written into a finished task's status */
const chose = v => (/\. Chose: (.*?)(\. Was: |$)/.exec(s(v))||[])[1]||"";
/* A task that changes both its project and its number does it in one step. Halfway, two tasks could have one name, and what follows could land on the other */
function together(ops){
  /* A history line's minutes and note are one change: sent apart, a save that arrived but lost its answer would look half there */
  for(let a=0; a+1<ops.length; a++){ const p = ops[a], n = ops[a+1]; if(p.t!=="Step history" || n.t!==p.t || p.kind!=="set" || n.kind!=="set" || n.k!==p.after) continue;
    const gap = []; for(let c=p.col+p.vals.length; c<n.col; c++) gap.push(c); if(n.col<p.col+p.vals.length || !gap.every(c => worked(p.t,c))) continue;
    ops.splice(a, 2, {...p, after:n.after, base:p.base.concat(gap.map(() => ""), n.base), vals:p.vals.concat(gap.map(() => ""), n.vals), cells:p.cells.concat(gap.map(() => ({})), n.cells)}); }
  for(let a=0; a<ops.length; a++){ const p = ops[a]; if(p.t!=="Steps" || p.kind!=="set" || p.col!==0 || p.vals.length!==1) continue;
    const b = ops.findIndex((x,i) => i>a && x.t==="Steps" && x.kind==="set" && x.at===p.at && x.col===2), n = ops[b]; if(!n) continue;
    ops[a] = {...p, after:n.after, base:[p.base[0], p.name, n.base[0]], vals:[p.vals[0], p.name, n.vals[0]], cells:[p.cells[0], cellOf(p.name), n.cells[0]]};
    if(n.vals.length>1) ops[b] = {...n, k:n.after, col:3, base:n.base.slice(1), vals:n.vals.slice(1), cells:n.cells.slice(1)}; else ops.splice(b,1); }
  return ops;
}
/* does a change name a row (was) that is no longer at that place in the kept copy? The script checks the same when the change goes straight to it,
   but a change kept for later is matched by what is at that place now */
function moved(grid, gids, requests){
  const name = id => Object.keys(gids).find(n => gids[n]===id), now = {};
  return requests.some(q => { const at = q.updateCells ? {id:q.updateCells.start.sheetId, row:q.updateCells.start.rowIndex} : q.deleteDimension ? {id:q.deleteDimension.range.sheetId, row:q.deleteDimension.range.startIndex} : null;
    if(!at) return false; const t = name(at.id); if(!t || !grid[t]) return false; const rows = now[t] || (now[t] = grid[t].slice()), r = rows[at.row]||[];
    const no = Array.isArray(q.was) && WHICH[t] && WHICH[t].some((c,j) => !same(r[c], q.was[j])); if(q.deleteDimension) rows.splice(at.row, 1); return !!no; });
}
function label(tab, a, b){ const i = {Projects:1, Steps:3, Items:7, "List items":3, Lists:1, "Step history":1}[tab]; return s(i===undefined ? "" : b[i]||a[i]) || tab; }
/* Lines of different rows can go on their own; anything with an added step or a removed row stays together */
function split(ops){
  if(ops.some(o => o.kind==="del" || (o.kind==="add" && o.t!=="List items") || (o.kind==="set" && o.t!=="List items" && o.t!=="Lists"))) return [ops];
  const by = new Map(); ops.forEach((o,n) => { const k = o.kind==="set" ? o.t+o.k : "add"+n; (by.get(k) || by.set(k,[]).get(k)).push(o); }); return [...by.values()];
}

/* A history line that is held for a question takes the changes waiting for that line (the minutes) with it: on their own they would find no line */
function withMinutes(ops, st){
  const mine = new Set(ops.filter(o => o.t==="Step history" && o.kind==="add").map(o => rowKey(o.t,o.row))); let all = ops;
  st.queue = st.queue.filter(x => { if(!x.ops.every(o => o.t==="Step history" && o.kind==="set" && mine.has(o.k))) return true; x.ops.forEach(o => mine.add(o.after)); all = all.concat(x.ops); return false; });
  return all;
}

/* ---------- Two new rows with one number ---------- */
function renumber(rows, t, row, waiting = []){
  const at = t==="Projects"||t==="Lists" ? 0 : 2, old = s(row[at]);
  /* numbers that waiting changes already use: two quick adds would otherwise trade theirs, and a tick follow the wrong one */
  waiting.forEach(o => { if(o.t!==t) return; if(o.kind==="add") rows = rows.concat([o.row]); else [o.k, o.after].forEach(k => { const a = k && JSON.parse(k); if(a && a[0]!=="row") rows = rows.concat([at ? [a[0],"",a[1]] : [a[0]]]); }); });
  const taken = new Set(rows.map(r => s(r[at]) && (at ? s(r[0])+" " : "")+s(r[at]))), pre = at ? s(row[0])+" " : "";
  const m = /^(P|[A-Z]+-)(\d+)$/.exec(old);
  if(m){ const hi = Number(m[2])>9000, used = rows.filter(r => !at || s(r[0])===s(row[0])).map(r => (new RegExp("^"+m[1]+"(\\d+)$").exec(s(r[at]))||[])[1]).filter(Boolean).map(Number).filter(n => hi===(n>9000));
    return m[1]+String(1+Math.max(hi?9000:0, ...used)).padStart(m[2].length,"0"); }
  let n = 2; while(taken.has(pre+old+"-"+n)) n++; return old+"-"+n;
}
/* later changes that name the old number follow it */
function follow(ops, ren){
  for(const o of ops){ const pidAt = o.t==="Step history" ? 9 : 0, row = o.kind==="add" ? o.row : o.kind==="del" ? o.row : null;
    const fix = k => { if(!k) return k; const a = JSON.parse(k);
      /* a history line goes by all its cells: number in column C, project in J */
      if(o.t==="Step history" && a[0]==="row" && !ren.project){ if(ren.t==="Steps" && a[10]===ren.pid && a[3]===ren.from) a[3] = ren.to; return JSON.stringify(a); }
      if(ren.project){ return JSON.stringify(a.map(x => x===ren.from ? ren.to : x)); } return a[0]===ren.pid && a[1]===ren.from && o.t===ren.t ? JSON.stringify([a[0], ren.to].concat(a.slice(2))) : k; };
    o.k = fix(o.k); o.after = fix(o.after);
    if(!row){
      /* a change to cells: a link to the new task, or a move into the new project, names the old number too */
      if(o.kind!=="set" || o.t!=="Steps") continue;
      const fixAt = (col, f) => { const j = col-o.col; if(j<0 || j>=o.vals.length) return; const v = f(s(o.vals[j])); o.base[j] = f(s(o.base[j])); if(v!==s(o.vals[j])){ o.vals[j] = v; o.cells[j] = cellOf(v); } };
      if(ren.project) fixAt(0, v => v===ren.from ? ren.to : v);
      else if(ren.t==="Steps" && o.k && JSON.parse(o.k)[0]===ren.pid) fixAt(11, v => v.replace(new RegExp("\\b"+ren.from+"\\b","g"), ren.to));
      continue; }
    const put = (i,v) => { row[i] = v; if(o.cells) o.cells[i] = cellOf(v); };
    if(ren.project){ if(s(row[pidAt])===ren.from) put(pidAt, ren.to); }
    else if(s(row[pidAt])===ren.pid){ if((o.t===ren.t || (ren.t==="Steps" && o.t==="Step history")) && s(row[2])===ren.from) put(2, ren.to);
      if(ren.t==="Steps" && o.t==="Steps" && s(row[11]).includes(ren.from)) put(11, s(row[11]).replace(new RegExp("\\b"+ren.from+"\\b","g"), ren.to)); }
  }
}

/* ---------- Laying one waiting change onto the Sheet as it is now ---------- */
function replay(grid, gids, ops, rest, force, renamed){
  const copy = {}, requests = [], clashes = [], done = new Set(); let sets = 0, moved = 0;
  const tab = t => copy[t] || (copy[t] = (grid[t]||[]).map(r => r.slice()));
  const find = (t,k) => tab(t).map((r,i) => i && isRow(t,r,k) ? i : 0).filter(Boolean);
  /* which row each request means, so the script refuses it if rows shift between this read and the write. Not for a row added by this same change: the script hasn't got it yet */
  const named = {}, names = t => named[t] || (named[t] = (grid[t]||[]).map(r => (WHICH[t]||[]).map(c => s((r||[])[c])))), was = (t,i) => WHICH[t] && i<names(t).length ? {was:names(t)[i]} : {};
  const mine = force===true, theirs = force==="theirs";   /* what the person picked, when asked */
  for(let n=0; n<ops.length; n++){ const o = ops[n], rows = tab(o.t), gid = gids[o.t];
    if(o.kind==="add"){
      const k = keyOf(o.t,o.row), hits = find(o.t,k);
      if(hits.some(i => sameRow(o.t, rows[i], o.row))) continue;   /* it arrived already: the answer got lost on the way back */
      if(hits.length && (o.t==="List items" || o.t==="Baby log") && s(o.row[KEYCOLS[o.t][0]])) continue;   /* their IDs are made at random, so it is this one, changed since */
      if(o.t==="Step history" && done.has(s(o.row[9])+" "+s(o.row[2]))) continue;
      if(hits.length && KEYCOLS[o.t] && !k.startsWith('["row",')){
        if(o.t==="Lists" && same(rows[hits[0]][1], o.row[1])) continue;
        if(o.t==="Work calendar"){ if(!theirs) clashes.push({label:o.label, gone:true, fields:[]}); continue; }
        const at = o.t==="Projects"||o.t==="Lists" ? 0 : 2, from = s(o.row[at]), ren = {t:o.t, pid:s(o.row[0]), from, to:renumber(rows, o.t, o.row, ops.concat(rest)), project:o.t==="Projects"};
        follow(ops, ren); follow(rest, ren); if(renamed && o.t==="Steps") renamed.add(ren.pid+" "+ren.from);
        /* a link to it may have been written before it: start over, with the new number everywhere */
        if(n) return replay(grid, gids, ops, rest, force, renamed); }
      append(rows, o.t, o.row.slice()); requests.push({appendCells:{sheetId:gid, rows:[{values:o.cells}], fields:"userEnteredValue"}, ...(o.t==="Steps" ? {unused:true} : {})});
    }else if(o.kind==="del"){
      const hits = find(o.t,o.k); if(!hits.length) continue;
      const i = hits.find(i => sameRow(o.t, rows[i], o.row)) || (mine ? hits[0] : 0);
      if(!i){ if(!theirs) clashes.push({label:o.label, fields:[{col:-1, mine:"removed", theirs:"changed"}]}); continue; }
      const meant = was(o.t,i); names(o.t).splice(i,1);
      rows.splice(i,1); requests.push({deleteDimension:{range:{sheetId:gid, dimension:"ROWS", startIndex:i, endIndex:i+1}}, ...meant});
    }else{
      sets++;
      const fits = i => o.vals.every((v,j) => worked(o.t,o.col+j) || same(rows[i][o.col+j], v));
      /* a task is the one with this number AND this title: a number can pass to another task while a change waits */
      const titled = o.title!==undefined && !(o.col<=3 && 3<o.col+o.vals.length);   /* a change to the title itself is compared cell for cell below */
      const numbered = find(o.t,o.k); let hits = numbered.filter(x => !titled || s(rows[x][3])===o.title);
      /* the number is there under another title: renamed by the other, or another task now. The person says which */
      if(!hits.length && numbered.length && !find(o.t,o.after).some(fits)){
        if(mine) hits = numbered;
        else { if(!theirs) clashes.push({label:o.label, fields:[{col:3, name:"Step", mine:o.title, theirs:s(rows[numbered[0]][3])}]}); continue; } }
      if(!hits.length){ if(find(o.t,o.after).some(fits)){ moved++; continue; } if(!theirs) clashes.push({label:o.label, gone:true, fields:[]}); continue; }
      const i = hits.find(x => o.vals.every((v,j) => worked(o.t,o.col+j) || same(rows[x][o.col+j], o.base[j]) || same(rows[x][o.col+j], v))) || hits[0], write = [], bad = [];
      const closed = v => /^(done|dropped|moved)/i.test(s(v)), now4 = s(rows[i][4]), mineNow = o.col<=4 && 4<o.col+o.vals.length && same(now4, o.vals[4-o.col]);
      /* not when this change finishes it too (the rules below handle that), nor for a task it only tidies up while finishing another: that one is left as it is */
      const closes = x => x.col<=4 && 4<x.col+x.vals.length && closed(x.vals[4-x.col]);
      if(!mine && o.t==="Steps" && o.status!==undefined && closed(now4) && !closed(o.status) && !closes(o) && !mineNow){
        const freeing = [8,9,11].some(c => c===o.col) && ops.some(x => x!==o && x.t==="Steps" && x.kind==="set" && x.k!==o.k && closes(x));
        if(freeing){ moved++; continue; }
        if(!theirs) clashes.push({label:o.label, fields:[{col:4, name:"Status", mine:s(o.status), theirs:now4}]}); else done.add(s(rows[i][0])+" "+s(rows[i][2])); continue; }
      /* made private, or no longer, since this was tapped: it isn't handed over or moved without asking */
      if(!mine && o.priv!==undefined && s(rows[i][17])!==o.priv && [0,2,16].some(c => c>=o.col && c<o.col+o.vals.length && !same(rows[i][c], o.vals[c-o.col]))){
        if(!theirs) clashes.push({label:o.label, fields:[{col:17, name:"Private", mine:o.priv||"no", theirs:s(rows[i][17])||"no"}]}); continue; }
      /* a task moved to another project, where someone else's now has its number: it takes the next one, as a new task does */
      let extra = null;
      if(o.t==="Steps"){ const will = c => { const j = c-o.col; return j>=0 && j<o.vals.length ? s(o.vals[j]) : s(rows[i][c]); }, pid = will(0), id = will(2);
        if((pid!==s(rows[i][0]) || id!==s(rows[i][2])) && rows.some((r,x) => x && x!==i && s(r[0])===pid && s(r[2])===id)){
          const ren = {t:o.t, pid, from:id, to:renumber(rows, o.t, [pid,"",id], ops.concat(rest)), project:false};
          if(2>=o.col && 2<o.col+o.vals.length){ o.vals[2-o.col] = ren.to; o.cells[2-o.col] = cellOf(ren.to); } else extra = ren.to;
          o.after = JSON.stringify([pid, ren.to]); follow(ops.slice(n+1), ren); follow(rest, ren); if(renamed) renamed.add(pid+" "+id); } }
      o.vals.forEach((v,j) => { const cur = rows[i][o.col+j], c = o.col+j; if(worked(o.t,c) || same(cur,v)) return;
        if(!mine && !same(cur,o.base[j])){
          /* both of us finished it, on different days: theirs stands */
          if(o.t!=="Lists" && c===4 && /^(done|dropped)/i.test(s(cur)) && s(cur).split(" ")[0]===s(v).split(" ")[0] && (!chose(v) || chose(v)===chose(cur))) return;
          /* both phones stopped the same feed or sleep: the first stop stands */
          if(o.t==="Baby log" && c===3 && s(cur) && s(v) && !s(o.base[j])) return;
          if((o.t==="Steps"||o.t==="List items") && c===22 && s(cur) && s(v)) return;
          bad.push({col:c, name:s((rows[0]||[])[c])||"Column "+(c+1), mine:s(v), theirs:s(cur)}); return; }
        write.push(j); });
      if(bad.length){ if(!theirs){ clashes.push({label:o.label, fields:bad}); continue; }
        if(o.t==="Steps" && bad.some(f => f.col===4)) done.add(s(rows[i][0])+" "+s(rows[i][2])); }   /* theirs stands; the rest of the change still goes */
      if(!write.length){ moved++; if(o.t==="Steps") done.add(s(rows[i][0])+" "+s(rows[i][2])); continue; }
      const meant = was(o.t,i), free = c => o.t==="Steps" && (c===0 || c===2) ? {unused:true} : {};
      /* neighbouring cells go as one piece, as the board sends them */
      for(let a=0; a<write.length;){ let b = a; while(b+1<write.length && write[b+1]===write[b]+1) b++; const c0 = o.col+write[a], part = o.cells.slice(write[a], write[b]+1); setCells(rows, i, c0, part.map(text));
        requests.push({updateCells:{start:{sheetId:gid, rowIndex:i, columnIndex:c0}, rows:[{values:part}], fields:"userEnteredValue"}, ...meant, ...free(c0)}); a = b+1; }
      if(extra){ setCells(rows, i, 2, [extra]); requests.push({updateCells:{start:{sheetId:gid, rowIndex:i, columnIndex:2}, rows:[{values:[cellOf(extra)]}], fields:"userEnteredValue"}, ...meant, unused:true}); }
    }
  }
  return {requests:clashes.length ? [] : requests, clashes, grid:clashes.length ? null : copy};
}

/* ---------- The part the page talks to ---------- */
function engine(send, db, onState, patience = 6000, locks = root && root.navigator && root.navigator.locks, {onSent, onChanged} = {}){
  const st = {queue:[], held:[], grid:{}, gids:{...GIDS}, stored:{}, offline:false, seq:0};
  let chain = Promise.resolve(), lineChain = Promise.resolve(), writes = 0, applied = 0, refreshed = 0, sent = 0;
  const renumbered = new Set();   /* tasks that took a new number while being sent, until the page has read them again */
  /* Two windows of the app share what is kept. The line of waiting changes has a record of its own, written only by the window that holds the lock,
     and read again each time it takes it: neither window writes over the other's changes, or sends them a second time */
  const across = f => locks ? locks.request("majenda-queue", f) : f();
  const LINE = ["queue", "held", "seq", "refused"];
  const save = () => { const rest = {...st}; LINE.forEach(k => delete rest[k]); return db.set("state", rest); };
  const saveLine = () => db.set("queue", Object.fromEntries(LINE.map(k => [k, st[k]])));
  const saveAll = async () => { await saveLine(); await save(); };
  const line = async () => { const q = await db.get("queue"); if(q) Object.assign(st, q); };
  /* change what waits: read it again, change it and keep it, with nobody else in between */
  const lined = f => { const go = () => locks ? locks.request("majenda-line", f) : f(); return lineChain = lineChain.then(go, go); };
  const edit = f => lined(async () => { await line(); const out = await f(); await saveAll(); return out; });
  const fresh = async () => { await line(); if(st.queue.length){ const v = await db.get("state"); if(v && v.grid) st.grid = v.grid; } };
  const ready = db.get("state").then(v => across(() => lined(async () => { if(v) Object.assign(st, v, {offline:false, gids:{...GIDS, ...v.gids}});   /* a tab added since this phone last saved */
    const q = await db.get("queue"); if(q) Object.assign(st, q); else await saveLine();
    /* the app was closed while a change was on its way: whether it arrived isn't known, so it waits like any other. One that did arrive is not repeated */
    if(st.queue.some(x => x.live)){ st.queue.forEach(x => { x.live = false; }); await saveLine(); }   /* sent late now: not timed, and the page is shown the board after */
    const left = await db.get("sending"); if(left){ split(left).forEach(part => st.queue.push({id:++st.seq, at:Date.now(), ops:part})); await saveAll(); await db.set("sending", null); } })));
  const tell = () => onState && onState({offline:st.offline, waiting:st.queue.length, held:st.held, sent, refused:st.queue.length ? st.refused||"" : ""});
  /* Google wouldn't save it (a full account): the change stays in line, and is tried again every few minutes, not all the time */
  const AGAIN = 5*60000;
  let tried = 0;
  const refused = a => !!(a.error && a.error.code==="refused");
  const lock = f => { const go = () => across(async () => { await ready; await lined(fresh); return f(); }); return chain = chain.then(go, go); };
  const post = async (fn, args) => { try{ const a = await send({do:"call", fn, args}); if(a.error) return {error:{code:"tool_error", message:a.error}}; st.offline = false; return JSON.parse(a.answer); }catch(e){ st.offline = true; throw e; } };
  const soon = (p, canSkip) => canSkip ? Promise.race([p, new Promise(ok => setTimeout(() => ok(null), patience))]) : p;
  const tabNames = () => Object.keys(st.gids).filter(n => !/^jenea private/i.test(n));
  const readAll = async only => { const names = only || tabNames().concat(Object.keys(st.grid).filter(n => !st.gids[n])), a = await post("read", [names.map(n => "'"+n+"'!A:AZ")]); if(a.error) throw new Error(a.error.text||a.error.message);
    const g = {}; names.forEach((n,i) => { g[n] = a.ok[i].map(r => r.map(x => s(x)===""?"":String(x))); }); return g; };
  /* a fresh copy of every tab, not more than once a minute, and not over a change that was made while it was being read */
  async function refresh(now){
    if(!now && Date.now()-refreshed<60000) return; refreshed = Date.now(); const at = writes, done = applied;
    try{ const g = await readAll(); if(at===writes && done===applied && !st.queue.length){ st.grid = g; await save(); } }catch(e){ refreshed = 0; }
    tell();
  }
  /* send what is waiting, oldest first. A change made just now (live) is timed, and doesn't make the page load itself again: it already shows it */
  const BUSY = /Someone else is saving/;
  const slow = () => edit(() => st.queue.forEach(x => { x.live = false; }));   /* it has to wait: not timed, and the page is shown the board once it goes */
  async function drain(){
    let waited = false;
    while(true){
      await lined(line); const head = st.queue[0]; if(!head) break;
      /* if the script answers that it can't be read, say why */
      let now; try{ now = await readAll(head.live ? [...new Set(head.ops.map(o => o.t))] : undefined); }catch(e){ await slow(); if(!st.offline){ tried = Date.now(); await edit(() => { st.refused = String(e.message||"The board can't be read."); }); } return; }
      /* replay may give a new task another number: worked out and kept in one go */
      const {b, r} = await edit(() => { const b = st.queue[0]; if(!b || b.id!==head.id) return {};
        const had = renumbered.size, r = replay(now, st.gids, b.ops, st.queue.slice(1).flatMap(x => x.ops), b.force, renumbered);
        if(renumbered.size>had) waited = true;   /* the page still shows the old number */
        if(r.clashes.length){ st.queue.shift(); st.held.push({...b, ops:withMinutes(b.ops, st), clashes:r.clashes}); }
        return {b, r}; });
      if(!b) continue;
      if(r.clashes.length){ sent++; waited = true; if(b.live && onSent) onSent(-1); continue; }
      let a = null;
      if(r.requests.length){
        try{ a = await post("write", [r.requests]); }catch(e){ await slow(); return; }
        /* busy, or Google wouldn't save: it stays in line and goes later */
        if(a.error && BUSY.test(a.error.text||"")){ await slow(); return; }
        if(refused(a)){ tried = Date.now(); await edit(() => { st.refused = a.error.text; st.queue.forEach(x => { x.live = false; }); }); return; }
        /* the script said no. "moved" may only mean the row shifted as it was read: try twice more, then ask */
        if(a.error){ const gone = await edit(() => { const x = st.queue.find(q => q.id===b.id); if(!x) return false; x.tries = (x.tries||0)+1; if(x.tries<3) return false;
              st.queue = st.queue.filter(q => q!==x); st.held.push({...x, ops:withMinutes(x.ops, st), clashes:[{label:x.ops[0].label, refused:a.error.text||"The board refused this change.", fields:[]}]}); return true; });
          if(gone){ sent++; waited = true; if(b.live && onSent) onSent(-1); } continue; }
      }
      applied++;
      await edit(() => { st.refused = ""; st.queue = st.queue.filter(x => x.id!==b.id);
        if(!st.queue.length) st.grid = {...st.grid, ...now, ...r.grid}; });
      if(!b.live){ sent++; waited = true; }
      if(b.live && onSent) onSent((Date.now()-b.at)/1000, a && a.ms>=0 ? a.ms/1000 : null);
      tell();
    }
    /* show the Sheet with what is still to come. After a change made just now, without holding up the next one */
    if(waited){ await refresh(true); if(onChanged) onChanged(); } else refresh();
  }
  const sync = now => lock(async () => { const had = sent; if(st.queue.length && (now || !st.refused || Date.now()-tried>=AGAIN)) await drain(); if(!st.queue.length) await flushRefiles(); tell(); return sent-had; });
  /* quick: something was tapped on the phone's widget. The kept rows are shown at once, and the page reads again right after */
  async function read(ranges, quick, instant){
    const seenNew = () => { if(!st.queue.length && ranges.some(r => /^'?Steps'?!/.test(r))) renumbered.clear(); };   /* the page is about to see the rows as they are */
    const rs = ranges.map(range), have = () => rs.every(r => r && st.grid[r.tab]), kept = () => ({ok:rs.map(r => r ? slice(st.grid, r) : [])});
    await lined(line); if(quick && ["Projects","Steps","Lists","List items"].every(t => st.grid[t])) return kept();
    /* finding the row a tap is about, or showing the change just made: the kept rows do, since sending compares them with the Sheet again */
    if(instant && instant.saving && have()){ if(st.queue.length && !st.offline && !st.refused) sync(); return kept(); }
    /* with a change waiting, send it first. Known to be offline: don't keep the screen waiting for that */
    if(st.queue.length){ const going = sync(); if(!st.offline && !st.refused) await soon(going, have()); }
    if(!st.queue.length){
      const at = writes, done = applied, asked = post("read", [ranges]).then(async a => { if(a.ok && at===writes && done===applied){ rs.forEach((r,i) => r && patch(st.grid, r, a.ok[i])); await save(); setTimeout(() => refresh(), 50); } tell(); return a; });
      asked.catch(() => {});
      /* a connection that is there but hardly moves: show the kept rows rather than wait */
      try{ const a = await soon(asked, have()); if(a){ if(a.ok) seenNew(); return a; } }catch(e){}
    }
    tell();
    if(!Object.keys(st.grid).length) return {error:{code:"offline"}};
    seenNew(); return kept();
  }
  const stale = requests => moved(st.grid, st.gids, requests) || requests.some(q => q.was && (q.updateCells ? q.updateCells.start : q.deleteDimension.range).sheetId===st.gids.Steps && renumbered.has(s(q.was[0])+" "+s(q.was[1])));
  /* what can be shown as done before the Sheet has it. A new task: nothing private, no links, and no other task changed with it. A task that is there: not its project, number or privacy, and its owner only when it isn't private */
  const quickly = ops => ops.every(o => o.t==="Step history" ? o.kind==="add" || (o.kind==="set" && o.col>=6 && o.col+o.vals.length<=9) : o.t!=="Steps" ? false
    : o.kind==="add" ? ops.filter(x => x.t==="Steps").length===1 && !s(o.row[11]) && !s(o.row[17])
    : o.kind==="set" && ![0,2,17].concat(o.priv ? [16] : []).some(c => c>=o.col && c<o.col+o.vals.length));
  /* keep it on the phone, say done, then send. null: it can't be written down, so it goes the long way */
  async function keepFirst(requests){
    await ready;
    const a = await lined(async () => {
      await fresh();
      if(stale(requests)) return {error:{code:"moved"}};
      const grid = JSON.parse(JSON.stringify(st.grid)), ops = record(grid, st.gids, requests);
      if(!ops || !quickly(ops)) return null;
      writes++; split(ops).forEach(part => st.queue.push({id:++st.seq, at:Date.now(), live:!st.offline && !st.refused, ops:part})); st.grid = grid; await saveAll();
      return {ok:true};
    });
    if(a && a.ok){ tell(); sync(); }
    return a;
  }
  function write(requests, instant){
    if(instant && instant.saving) return keepFirst(requests).then(a => a || write(requests));
    return lock(async () => {
      writes++;
      if(stale(requests)) return {error:{code:"moved"}};   /* the page read before rows shifted here */
      const grid = JSON.parse(JSON.stringify(st.grid)), ops = record(grid, st.gids, requests);
      if(!st.queue.length){
        if(ops) await db.set("sending", ops);
        try{ const a = await post("write", [requests]);
          if(refused(a) && ops){ st.refused = a.error.text; tried = Date.now(); }   /* kept below, to be sent later */
          else{ if(a.ok){ st.refused = ""; if(ops) st.grid = grid; else refreshed = 0; await saveAll(); } if(ops) await db.set("sending", null); tell(); return a; }
        }catch(e){}
      }
      if(!ops){ tell(); return {error:{code:"offline"}}; }
      split(ops).forEach(part => st.queue.push({id:++st.seq, at:Date.now(), ops:part})); st.grid = grid; await saveAll(); await db.set("sending", null); tell();
      return {ok:true};
    }).then(a => { if(st.queue.length && !st.offline && !st.refused) sync(); return a; });
  }
  async function api(fn, args, quick, instant){
    await ready; const rest = args.slice(1);   /* the page's first argument is its key; send() adds its own */
    if(fn==="read") return read(rest[0], quick, instant);
    if(fn==="write") return write(rest[0], instant);
    if(fn==="store"){ const [p, v] = rest[0], col = p.split("/")[0], l = st.stored[col] = (st.stored[col]||[]).filter(x => x.id!==p.slice(col.length+1)); l.push({id:p.slice(col.length+1), v}); 
      try{ return await post(fn, rest); }catch(e){ (st.later = st.later||{})[p] = v; await save(); tell(); return {ok:true}; } }
    if(fn==="stored"){ try{ await flushStored(); const a = await post(fn, rest); if(a.ok){ st.stored[rest[0]] = a.ok; await save(); } return a; }catch(e){ return {ok:st.stored[rest[0]]||[]}; } }
    /* a photo moving with its line waits for the connection, as the move itself does */
    if(fn==="refile"){ (st.refiles = st.refiles||[]).push(rest); await save(); await sync(); return {ok:true}; }
    /* anything else may be about a row that is still on its way (a file, a calendar event): that goes first */
    if(instant && fn!=="perf" && st.queue.length && !st.offline && !st.refused) await sync();
    const about = JSON.stringify(rest);
    if([...renumbered].some(k => about.includes(k.replace(" ","|")+'"'))) return {error:{code:"moved"}};
    try{ return await post(fn, rest); }catch(e){ tell(); return {error:{code:"offline"}}; }
  }
  /* after the changes themselves, so the place a file moves to is there */
  async function flushRefiles(){ while((st.refiles||[]).length){ try{ await post("refile", st.refiles[0]); }catch(e){ return; } st.refiles.shift(); await save(); } }
  async function flushStored(){ for(const [p,v] of Object.entries(st.later||{})){ await post("store", [[p,v]]); delete st.later[p]; } }
  return {
    ready, state:st,
    api:(fn, args, quick, instant) => api(fn, args, quick, instant).then(a => JSON.stringify(a)),
    sync:now => flushStored().catch(() => {}).then(() => sync(now===true)),
    /* the person gave up on the change that is next in line */
    drop:() => lock(async () => { await edit(() => { st.queue.shift(); st.refused = ""; }); await refresh(true); sent++; tell(); }),
    tables:t => { Object.assign(st.gids, t); return save(); },
    fill:() => ready.then(() => refresh(true)),
    /* the person chose: mine is written over theirs, or dropped. "again" is for a change the board refused: sent once more, asking as before if it clashes */
    choose:(id, mine) => lock(async () => { const b = await edit(() => { const i = st.held.findIndex(x => x.id===id); if(i<0) return null; const b = st.held.splice(i,1)[0]; st.refused = "";
        /* keeping the board's version drops only what clashed: the rest of what was done still goes. A change the board refused is dropped whole */
        const go = mine || !b.clashes.some(c => c.refused); if(go) st.queue.unshift({id:b.id, at:b.at, ops:b.ops, force:mine==="again" ? b.force : mine ? true : "theirs"}); return {go}; });
      if(!b) return; if(b.go) await drain(); else await refresh(true); sent++; tell(); })
  };
}
/* what this copy can keep first: the page asks, since the installed app can be older than the page */
const api = {engine, record, replay, split, patch, slice, range, GIDS, KEEPS:3};
if(typeof module!=="undefined") module.exports = api; else root.Offline = api;
})(typeof self!=="undefined" ? self : this);
