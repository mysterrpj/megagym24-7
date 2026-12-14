// Minimal read-only Firestore adapter for OAuth sessions. No mutation API is exposed.
function decode(value) {
    if (value.stringValue !== undefined) return value.stringValue;
    if (value.integerValue !== undefined) return Number(value.integerValue);
    if (value.doubleValue !== undefined) return value.doubleValue;
    if (value.booleanValue !== undefined) return value.booleanValue;
    if (value.timestampValue !== undefined) return value.timestampValue;
    if (value.nullValue !== undefined) return null;
    if (value.mapValue) return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([key, v]) => [key, decode(v)]));
    if (value.arrayValue) return (value.arrayValue.values || []).map(decode);
    return value;
}
function createReadOnlyDb(projectId, accessToken) {
    if (!accessToken) throw new Error('Missing OAuth access token');
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
    let reads = 0;
    async function request(url, body) {
        reads++;
        const response = await fetch(url, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        if (response.status === 404) return null;
        const result = await response.json();
        if (!response.ok) throw new Error(`Firestore read failed (${response.status}): ${result.error?.message || 'unknown'}`);
        return result;
    }
    function document(doc) {
        return { id: doc.name.split('/').pop(), exists: true, data: () => Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) => [k, decode(v)])) };
    }
    return {
        get readRequests() { return reads; },
        collection(collectionId) {
            const filters = [];
            const query = {
                where(field, operator, value) {
                    if (operator !== '==' || typeof value !== 'string') throw new Error('Only string equality reads are supported');
                    const filter = { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } };
                    return buildQuery([...filters, filter]);
                },
                async get() { return buildQuery([]).get(); },
                doc(id) {
                    return { async get() {
                        const result = await request(`${base}/${encodeURIComponent(collectionId)}/${encodeURIComponent(id)}`);
                        return result ? document(result) : { id, exists: false, data: () => undefined };
                    } };
                }
            };
            function buildQuery(conditions, maxResults) {
                return {
                    limit(count) {
                        if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid query limit');
                        return buildQuery(conditions, count);
                    },
                    where(field, operator, value) {
                        if (operator !== '==' || typeof value !== 'string') throw new Error('Only string equality reads are supported');
                        return buildQuery([...conditions, { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } }], maxResults);
                    },
                    async get() {
                        const structuredQuery = { from: [{ collectionId }] };
                        if (maxResults) structuredQuery.limit = maxResults;
                        if (conditions.length) structuredQuery.where = conditions.length === 1 ? conditions[0] : { compositeFilter: { op: 'AND', filters: conditions } };
                        const result = await request(`${base}:runQuery`, { structuredQuery });
                        const docs = result.filter(row => row.document).map(row => document(row.document));
                        return { docs, empty: !docs.length, size: docs.length };
                    }
                };
            }
            return query;
        }
    };
}
module.exports = { createReadOnlyDb, decode };
