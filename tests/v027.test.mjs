import test from 'node:test';
import assert from 'node:assert/strict';
import { attachLoot } from '../loot.js';
import { emptyMem, normalizeResult, validateResult, applyResult, groupErrors, declareUnknownNames, onlyUnknownNames, declaredCopy } from '../core.js';

const chunkOf = (from, to) => ({ from, to, indices: Array.from({ length: to - from + 1 }, (_, i) => from + i), text: '' });
const pt = (text, msgs) => ({ text, kind: 'change', key: true, msgs });

test('bare names are linked to the one entity they name (declared in this reply)', () => {
    const data = {
        entities: [{ ref: 'new1', type: 'person', name: 'Theo' }, { ref: 'new2', type: 'person', name: 'Mara', aliases: ['MRA'] }, { ref: 'new3', type: 'item', name: 'Pip the paper kite', aliases: ['Pip'] }],
        scenes: [{ scene: 'new', title: 'Fair', outline: 'They played.', who: ['Theo', 'MRA'], points: [pt('Theo won the kite.', [1])] }],
        changes: [{ op: 'add', type: 'item', entity: 'Pip', holder: 'Theo', text: 'Won at the ring toss.', msgs: [1] }],
    };
    const notes = normalizeResult(data, { mem: emptyMem(), chunk: chunkOf(0, 3) });
    assert.deepEqual(data.scenes[0].who, ['new1', 'new2']);
    assert.equal(data.changes[0].entity, 'new3');
    assert.equal(data.changes[0].holder, 'new1');
    assert.ok(notes.some(n => n.includes('"Theo" -> new1')));
    assert.deepEqual(validateResult(data, { mem: emptyMem(), chunk: chunkOf(0, 3) }), []);
});

test('a name shared by two entities is not guessed', () => {
    const mem = emptyMem();
    mem.entities.push({ id: 'e1', type: 'item', name: 'Pip the paper kite', aliases: ['Pip'] }, { id: 'e2', type: 'place', name: 'Pip Lane', aliases: ['Pip'] },
        { id: 'e3', type: 'person', name: 'Theo', aliases: [] });
    const data = { scenes: [{ scene: 'new', title: 'T', outline: 'O', who: ['theo'], points: [pt('x', [0])] }],
        changes: [{ op: 'add', type: 'item', entity: 'Pip', holder: 'Theo', text: 't', msgs: [0] }] };
    normalizeResult(data, { mem, chunk: chunkOf(0, 1) });
    assert.deepEqual(data.scenes[0].who, ['e3']);
    assert.equal(data.changes[0].entity, 'Pip');
    assert.equal(data.changes[0].holder, 'e3');
    assert.ok(validateResult(data, { mem, chunk: chunkOf(0, 1) }).some(e => e.includes('"Pip"')));
});

test('a point keeps only message numbers inside its own scene; one with none inside goes to its scene (v0.7.7-a2)', () => {
    const mem = emptyMem();
    const data = { scenes: [
        { scene: 'new', title: 'A', outline: 'O', points: [pt('round', [52, 53, 55]), pt('tea', [55])] },
        { scene: 'new', start: 55, title: 'B', outline: 'O', points: [pt('tea', [55])] },
    ] };
    const notes = normalizeResult(data, { mem, chunk: chunkOf(50, 56) });
    assert.deepEqual(data.scenes[0].points[0].msgs, [52, 53]);
    // before v0.7.7-a2 the second point stayed and was rejected; now it goes to scene B (a3: kept as written, not merged)
    assert.equal(data.scenes[0].points.length, 1);
    assert.deepEqual(data.scenes[1].points.map(p => [p.text, p.msgs]), [['tea', [55]], ['tea', [55]]]);
    assert.ok(notes.includes('point:1>2'));
    assert.deepEqual(validateResult(data, { mem, chunk: chunkOf(50, 56) }), []);
    const { mem: next } = applyResult(mem, data, chunkOf(50, 56));
    assert.equal(next.scenes[0].segs[0].points.length, 1);
});

test('repeated name errors are shown as one line', () => {
    const lines = groupErrors([
        'scenes[0].who[0] "Theo" is not a known entity id or a ref declared in "entities".',
        'changes[0] ("x").entity "Theo" is not a known entity id or a ref declared in "entities".',
        'changes[1] ("y").holder "Mara" is not a known entity id or a ref declared in "entities".',
        'scenes[0].title is empty.',
    ]);
    assert.equal(lines.length, 2);
    assert.ok(lines[0].includes('"Theo" ×2') && lines[0].includes('"Mara" ×1'));
    assert.equal(lines[1], 'scenes[0].title is empty.');
});

test('a later scene marked "continue" is merged into the scene before it', () => {
    const mem = emptyMem();
    const data = { scenes: [
        { scene: 'new', title: 'Fair', outline: 'They played.', who: ['e1'], notes: 'First half.', points: [pt('a', [0])], ended: false },
        { scene: 'continue', title: 'Fair 2', outline: 'They kept playing.', who: ['e2'], notes: 'Second half.', points: [pt('b', [2])], ended: true, star: true },
        { scene: 'new', start: 4, title: 'Drive', outline: 'They left.', points: [pt('c', [4])] },
    ] };
    mem.entities.push({ id: 'e1', type: 'person', name: 'Theo', aliases: [] }, { id: 'e2', type: 'person', name: 'Mara', aliases: [] });
    const notes = normalizeResult(data, { mem, chunk: chunkOf(0, 5) });
    assert.ok(notes.includes('merged:2>1'));
    assert.equal(data.scenes.length, 2);
    const s0 = data.scenes[0];
    assert.deepEqual(s0.points.map(p => p.text), ['a', 'b']);
    assert.equal(s0.outline, 'They played. They kept playing.');
    assert.equal(s0.notes, 'First half. Second half.');
    assert.deepEqual(s0.who, ['e1', 'e2']);
    assert.equal(s0.ended, true);
    assert.equal(s0.star, true);
    assert.equal(s0.title, 'Fair');
    assert.deepEqual(validateResult(data, { mem, chunk: chunkOf(0, 5) }), []);
    const { mem: next } = applyResult(mem, data, chunkOf(0, 5));
    assert.deepEqual(next.scenes.map(s => [s.title, s.segs[0].from, s.segs[0].to]), [['Fair', 0, 3], ['Drive', 4, 5]]);
});

// v0.7.5-a21: names written instead of ids on the last reply (a first save: nothing known yet to link them to).
const namedReply = () => ({
    scenes: [{ scene: 'new', title: 'Fair', outline: 'They played.', who: ['Theo', 'Mara'], points: [pt('Theo won the kite.', [1])] }],
    entities: [{ ref: 'new1', type: 'item', name: 'paper kite' }],
    changes: [{ op: 'add', type: 'item', entity: 'new1', holder: 'Theo', text: 'Won at the ring toss.', msgs: [1] },
        { op: 'add', type: 'party', aspect: 'relation', entity: 'Mara', text: 'Cheered for Theo.', msgs: [1] }],
});
const tryDeclare = (data, mem = emptyMem()) => {
    const chunk = chunkOf(0, 3);
    normalizeResult(data, { mem, chunk });
    const errors = validateResult(data, { mem, chunk });
    const copy = structuredClone(data), made = declareUnknownNames(copy, errors, { mem });
    return { errors, copy, made, again: made ? validateResult(copy, { mem, chunk }) : null };
};

test('a21: the retry line says how to declare an unknown name; the screen line stays short', () => {
    const errs = ['scenes[0].who[0] "Theo" is not a known entity id or a ref declared in "entities".'];
    assert.ok(groupErrors(errs, { retry: true })[0].includes('{"ref": "new1", "type": "person", "name": "Theo"}'));
    assert.ok(!groupErrors(errs)[0].includes('For EACH'));
    assert.ok(onlyUnknownNames(errs) && !onlyUnknownNames([...errs, 'scenes[0].title is empty.']) && !onlyUnknownNames([]));
});

test('a21: names used as ids, and nothing else wrong, are declared as new entities by where they are used', () => {
    const r = tryDeclare(namedReply());
    assert.ok(r.errors.length && onlyUnknownNames(r.errors));
    assert.deepEqual(r.made.map(x => [x.name, x.type]), [['Theo', 'person'], ['Mara', 'person']]);
    assert.deepEqual(r.again, []);
    assert.deepEqual(r.copy.scenes[0].who, r.made.map(x => x.ref));
    assert.equal(r.copy.changes[0].holder, r.made[0].ref);
    const { mem } = applyResult(emptyMem(), r.copy, chunkOf(0, 3));
    assert.deepEqual(mem.entities.map(e => [e.type, e.name]).sort(), [['item', 'paper kite'], ['person', 'Mara'], ['person', 'Theo']]);
});

test('a21: an item record about an undeclared name declares an item', () => {
    const d = namedReply();
    d.changes.push({ op: 'add', type: 'item', entity: 'brass key', holder: 'new1', text: 'Tied to the kite.', msgs: [1] });
    d.changes[2].holder = 'Theo';
    const r = tryDeclare(d);
    assert.equal(r.made.find(x => x.name === 'brass key').type, 'item');
    assert.deepEqual(r.again, []);
});

test('a21: nothing is declared when another error is left, a name could be a known one, looks like a ref, or types clash', () => {
    let d = namedReply(); d.changes[0].msgs = [9];
    assert.equal(tryDeclare(d).made, null);
    d = namedReply(); d.entities[0].aliases = ['Mara'];
    assert.equal(tryDeclare(d).made, null, 'an alias of something declared in this reply');
    d = namedReply(); d.scenes[0].who = ['Theo', 'new7']; d.changes[1].entity = 'new7';
    assert.equal(tryDeclare(d).made, null, 'an undeclared ref');
    d = namedReply(); d.changes.push({ op: 'add', type: 'item', entity: 'Mara', text: 'x', msgs: [1] });
    assert.equal(tryDeclare(d).made, null, 'a person in one place and an item in another');
    const mem = emptyMem(); mem.entities.push({ id: 'e1', type: 'person', name: 'Theodore', aliases: ['Theo'] }, { id: 'e2', type: 'place', name: 'Theo Hall', aliases: ['Theo'] });
    assert.equal(tryDeclare(namedReply(), mem).made, null, 'a name two known entities share');
});

test('a22: a ref made from an id-like "id" stays allowed in the declared copy (GPT review of a21, P2)', () => {
    const data = { scenes: [{ scene: 'new', title: 'Fair', outline: 'They played.', who: ['Theo'], points: [pt('Won.', [1])] }],
        entities: [{ id: 'e20', type: 'item', name: 'paper kite' }],
        changes: [{ op: 'add', type: 'item', entity: 'e20', holder: 'Theo', text: 'Won it.', msgs: [1] }] };
    const mem = emptyMem(), chunk = chunkOf(0, 3);
    normalizeResult(data, { mem, chunk });
    const errors = validateResult(data, { mem, chunk });
    assert.ok(onlyUnknownNames(errors));
    const got = declaredCopy(data, errors, { mem, chunk });
    assert.ok(got, 'the copy passes');
    assert.equal(got.data.changes[0].entity, 'e20');
    assert.equal(got.data.changes[0].holder, got.made[0].ref);
    assert.equal(data.changes[0].holder, 'Theo', 'the reply itself is not changed');
    const { mem: next } = applyResult(mem, got.data, chunk);
    assert.deepEqual(next.entities.map(e => [e.type, e.name]).sort(), [['item', 'paper kite'], ['person', 'Theo']]);
    assert.equal(declaredCopy(data, [...errors, 'scenes[0].title is empty.'], { mem, chunk }), null);
});

// v0.7.7-a2 (real use: checkpoints failed over one point that cited only messages of another scene of the same reply)
const twoScenes = (a, b, c) => ({ scenes: [
    { scene: 'new', title: 'A', outline: 'O', points: a },
    { scene: 'new', start: 54, title: 'B', outline: 'O', points: b },
    ...(c ? [{ scene: 'new', start: 57, title: 'C', outline: 'O', points: c }] : []),
] });
test('(a2) a point citing only messages of another scene is moved there, in message order', () => {
    const data = twoScenes([pt('door', [50]), pt('rain', [55])], [pt('lamp', [54]), pt('tea', [56])]);
    const notes = normalizeResult(data, { mem: emptyMem(), chunk: chunkOf(50, 56) });
    assert.deepEqual(data.scenes[0].points.map(p => p.text), ['door']);
    assert.deepEqual(data.scenes[1].points.map(p => p.text), ['lamp', 'rain', 'tea']);
    assert.ok(notes.includes('point:1>2'));
    assert.deepEqual(validateResult(data, { mem: emptyMem(), chunk: chunkOf(50, 56) }), []);
    const { mem } = applyResult(emptyMem(), data, chunkOf(50, 56));
    assert.equal(mem.scenes.length, 2);
    // a later scene's point citing an earlier scene goes back too
    const back = twoScenes([pt('door', [50])], [pt('lamp', [54]), pt('note', [51, 52])]);
    normalizeResult(back, { mem: emptyMem(), chunk: chunkOf(50, 56) });
    assert.deepEqual(back.scenes.map(s => s.points.map(p => p.text)), [['door', 'note'], ['lamp']]);
});
test('(a2) nothing is moved when the place is not settled; the reply is asked again as before', () => {
    const v = d => validateResult(d, { mem: emptyMem(), chunk: chunkOf(50, 60) });
    const outside = e => e.some(x => x.includes('cites only messages outside this scene'));
    // spread over two other scenes
    let d = twoScenes([pt('door', [50]), pt('both', [55, 58])], [pt('lamp', [54])], [pt('end', [57])]);
    normalizeResult(d, { mem: emptyMem(), chunk: chunkOf(50, 60) });
    assert.equal(d.scenes[0].points.length, 2); assert.ok(outside(v(d)));
    // it is the only point of its scene (the scene bounds are more likely wrong)
    d = twoScenes([pt('rain', [55])], [pt('lamp', [54])]);
    assert.ok(!normalizeResult(d, { mem: emptyMem(), chunk: chunkOf(50, 60) }).some(n => n.startsWith('point:')));
    assert.ok(outside(v(d)));
    // a start that is not clean
    for (const start of ['soon', 50]) {
        d = twoScenes([pt('door', [50]), pt('rain', [55])], [pt('lamp', [54])]); d.scenes[1].start = start;
        assert.ok(!normalizeResult(d, { mem: emptyMem(), chunk: chunkOf(50, 60) }).some(n => n.startsWith('point:')), String(start));
    }
    // a cited number outside the batch, or one that is not a number
    for (const msgs of [[99], [55, 'x']]) {
        d = twoScenes([pt('door', [50]), pt('rain', msgs)], [pt('lamp', [54])]);
        assert.ok(!normalizeResult(d, { mem: emptyMem(), chunk: chunkOf(50, 60) }).some(n => n.startsWith('point:')), JSON.stringify(msgs));
        assert.equal(d.scenes[0].points.length, 2);
    }
});
test('(a3) a point of the same text there is not merged: both points and their fields stay (GPT review of a2)', () => {
    // swapped evidence: each goes to its own scene, nothing is cut away
    let d = twoScenes([pt('door', [50]), pt('They had tea together.', [56])], [pt('lamp', [54]), pt('They had tea together.', [51])]);
    let notes = normalizeResult(d, { mem: emptyMem(), chunk: chunkOf(50, 56) });
    assert.deepEqual(notes.filter(n => n.startsWith('point:')), ['point:1>2', 'point:2>1']);
    assert.deepEqual(d.scenes.map(s => s.points.map(p => [p.text, p.msgs])),
        [[['door', [50]], ['They had tea together.', [51]]], [['lamp', [54]], ['They had tea together.', [56]]]]);
    assert.deepEqual(validateResult(d, { mem: emptyMem(), chunk: chunkOf(50, 56) }), []);
    // the moved point keeps its own fields (loot ids, key) next to a same-text point
    const moved = { text: 'Tea was poured.', kind: 'moment', key: true, msgs: [55], lootIds: ['L1'] };
    d = twoScenes([pt('door', [50]), moved], [{ text: 'tea was poured.', kind: 'moment', key: false, msgs: [56] }]);
    notes = normalizeResult(d, { mem: emptyMem(), chunk: chunkOf(50, 56) });
    assert.ok(notes.includes('point:1>2'));
    assert.equal(d.scenes[1].points.length, 2);
    assert.equal(d.scenes[1].points[0], moved);
    assert.deepEqual([moved.lootIds, moved.key, moved.msgs], [['L1'], true, [55]]);
    assert.deepEqual(validateResult(d, { mem: emptyMem(), chunk: chunkOf(50, 56) }), []);
    const used = attachLoot(d, [{ id: 'L1', msg: 55, text: 'x' }]);
    assert.ok(used.has('L1') && moved.loot?.length === 1 && [...used.why].length === 0);
});
test('(a2) the output format says a spirit or living object that acts on its own is a person', async () => {
    const { OUTPUT_FORMAT } = await import('../prompts.js');
    assert.match(OUTPUT_FORMAT, /A spirit or living object that speaks or acts on its own is a "person"\./);
});
