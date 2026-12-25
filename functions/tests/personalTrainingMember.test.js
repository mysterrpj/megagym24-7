const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lookupPersonalTrainingMemberHandler: lookup } = require('../lib/classReservations');

const input = { dni: '01234567', phone: '987654321' };
const member = { ...input, name: ' Ana Pérez ', phone: '+51 987-654-321', email: 'private@example.org' };
function fixture(rows = [member]) {
    const counters = new Map();
    let reads = 0;
    const store = {
        runTransaction: fn => fn({
            get: async key => ({data: () => counters.get(key)}),
            set: (key, value) => counters.set(key, value),
        }),
        collection(name) {
            if (name === 'classReservationRateLimits') return {doc: key => key};
            assert.equal(name, 'members');
            reads++;
            return {where(field, op, value) {
                assert.equal(field, 'dni');
                assert.equal(op, '==');
                const docs = rows.filter(row => row.dni === value).map(row => ({data: () => row}));
                return {
                    select(...fields) { assert.deepEqual(fields, ['phone', 'name']); return this; },
                    limit(n) { assert.equal(n, 2); return this; },
                    get: async () => ({size: docs.length, docs}),
                };
            }};
        },
    };
    return {counters, reads: () => reads, run: (data, ip = '192.0.2.1', auth) => lookup(data, {rawRequest: {ip}, auth}, store)};
}

test('DNI alone, partial phones and malformed identifiers never read members', async () => {
    const f = fixture();
    for (const data of [{dni: input.dni}, {...input, phone: '4321'}, {...input, dni: '1234567x'}, {...input, dni: 12345678}]) {
        await assert.rejects(f.run(data), {code: 'invalid-argument'});
    }
    assert.equal(f.reads(), 0);
});

test('only exact pair returns the name and nothing else; all misses look alike', async () => {
    assert.deepEqual(await fixture().run(input), {matched: true, name: 'Ana Pérez', phone: input.phone});
    for (const rows of [[], [member, member], [{...member, phone: '987654320'}], [{...member, phone: null}], [{...member, name: ''}]]) {
        assert.deepEqual(await fixture(rows).run(input), {matched: false});
    }
});

test('misses consume separate hourly limits for DNI, normalized phone and IP before lookup', async () => {
    for (const scope of ['dni', 'phone', 'ip']) {
        const f = fixture([]);
        const limit = scope === 'ip' ? 30 : 5;
        const attempt = i => f.run({
            dni: scope === 'dni' ? input.dni : String(10000000 + i),
            phone: scope === 'phone' ? (i % 2 ? '+51' : '') + input.phone : String(900000000 + i),
            ip: `ignored-${i}`,
        }, scope === 'ip' ? '192.0.2.1' : `192.0.2.${i}`);
        for (let i = 0; i < limit; i++) await attempt(i);
        await assert.rejects(attempt(limit), {code: 'resource-exhausted'});
        assert.equal(f.reads(), limit);
        for (const [key, counter] of f.counters) {
            assert.match(key, /^[0-9a-f]{64}$/);
            counter.windowStart -= 3600001;
        }
        assert.deepEqual(await attempt(limit), {matched: false});
    }
});

test('a verified Firebase phone lets the owner autofill both fields with just their DNI', async () => {
    const run = phone => fixture().run({dni: input.dni}, undefined, {token: {phone_number: phone}});
    assert.deepEqual(await run('+51987654321'), {matched: true, name: 'Ana Pérez', phone: input.phone});
    assert.deepEqual(await run('+51987654320'), {matched: false});
});
