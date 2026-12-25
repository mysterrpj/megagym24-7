const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPublicClassSchedule, reservationSession, canCancelPublicReservation } = require('../lib/classReservations');
const now = Date.parse('2026-06-01T05:00:00-05:00');
const base = { serviceType: 'personalized', status: 'active', publicBookingEnabled: true, capacity: 5, price: 8 };
const payment = { collectorName: 'Test', sameNumber: true, yapePhone: '+51900000000', whatsappPhone: '+51900000000', pinHash: 'a'.repeat(64), pinSalt: 'b'.repeat(32) };

function storeFor(settings, records) {
    return { collection(name) {
        if (name === 'classBookingSettings') return { doc(id) {
            assert.equal(id, 'personalizedPayment');
            return { get: async () => ({ data: () => settings }) };
        } };
        if (name === 'classes') return { select: (...keys) => ({ get: async () => ({
            docs: records.map((record, i) => ({ id: String(i), data: () => Object.fromEntries(Object.entries(record).filter(([key]) => keys.includes(key))) }))
        }) }) };
        assert.equal(name, 'bookings');
        return { where() { return this; }, select() { return this; }, limit() { return this; }, get: async () => ({ size: 0, docs: [] }) };
    } };
}

test('personalized schedule exposes all 24 mixed-format shifts only after Yape setup', async () => {
    const records = Array.from({ length: 24 }, (_, i) => ({ ...base,
        ...(i % 2 ? { dayIndex: String(i % 7), day: 1 } : { day: i % 7 + 1 }),
        time: ['6:30', '06:45', '8:00', '17:00'][Math.floor(i / 7)]
    }));
    for (const override of [{ status: 'inactive' }, { publicBookingEnabled: false }, { serviceType: 'group' }, { price: 6 }, { capacity: 6 }, { time: '6:60' }]) {
        records.push({ ...records[0], ...override });
    }
    const load = settings => loadPublicClassSchedule({ serviceType: 'personalized' }, storeFor(settings, records), now);
    assert.equal((await load(undefined)).days.flatMap(day => day.classes).length, 0);
    assert.equal((await load(undefined)).whatsappPhone, undefined);
    assert.equal((await load({ ...payment, whatsappPhone: '+51907935299' })).whatsappPhone, undefined);
    const { days, whatsappPhone } = await load({ ...payment, sameNumber: false, whatsappPhone: '+51900000001' });
    assert.equal(whatsappPhone, '+51900000001');
    assert.equal(days.flatMap(day => day.classes).length, 24);
    days.forEach(({ classes }, index) => {
        assert.deepEqual(classes.map(c => c.time), ['06:30', '06:45', '08:00', '17:00'].slice(0, index < 3 ? 4 : 3));
        classes.forEach(c => {
            assert.equal(Number(c.id) % 7, index);
            assert.equal(c.price, 8);
            assert.equal(c.availableSpots, 5);
            assert.equal(c.bookingOpen, true);
        });
    });
});

test('future public personalized reservations can release a confirmed seat without changing group rules', () => {
    const booking = { serviceType: 'personalized', source: 'public', status: 'confirmed', startsAt: { toMillis: () => now + 1 } };
    assert.equal(canCancelPublicReservation(booking, now), true);
    assert.equal(canCancelPublicReservation(booking, now + 1), false);
    assert.equal(canCancelPublicReservation({ ...booking, checkedIn: true }, now), false);
    assert.equal(canCancelPublicReservation({ ...booking, serviceType: 'group' }, now), false);
    assert.equal(canCancelPublicReservation({ ...booking, serviceType: 'group', status: 'pending' }, now), true);
    assert.equal(canCancelPublicReservation({ ...booking, source: 'admin' }, now), false);
});

test('personalized session uses normalized Lima time for opening and closure', () => {
    const shift = { ...base, day: 1, time: '6:30', paymentInstructions: 'Yape' };
    const starts = Date.parse('2026-06-01T11:30:00Z');
    assert.equal(reservationSession(shift, '2026-06-01', true, now).startsAt, starts);
    assert.equal(reservationSession(shift, '2026-06-01', true, starts).bookingOpen, false);
});
