// Offline mobile smoke test. Bundle real page components, never initialize Firebase or Twilio.
// Run after vite build with PLAYWRIGHT_MODULE pointing at playwright or playwright-core.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function test() {
    const assets = path.resolve(process.env.TEST_DIST || 'dist', 'assets');
    const css = fs.readdirSync(assets).filter(file => file.endsWith('.css')).map(file => fs.readFileSync(path.join(assets, file), 'utf8')).join('\n');
    const bundle = await build({
        stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
            import {createRoot} from 'react-dom/client';
            import {MemoryRouter} from 'react-router-dom';
            import {PublicPersonalTrainingPage} from '@/pages/PublicPersonalTrainingPage';
            import {ClassPaymentSettingsCard} from '@/components/classes/ClassPaymentSettingsCard';
            createRoot(document.querySelector('main')).render(<MemoryRouter>{location.pathname === '/panel'
              ? <ClassPaymentSettingsCard serviceType="personalized"/> : <PublicPersonalTrainingPage/>}</MemoryRouter>);` },
        alias: { '@': path.resolve('src') }, bundle: true, write: false, jsx: 'automatic',
        plugins: [{ name: 'fake-firebase', setup(plugin) {
            plugin.onResolve({ filter: /^(firebase\/functions|@\/lib\/firebase|\.\/firebase)$/ }, ({ path }) => ({ path, namespace: 'offline' }));
            plugin.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({ contents: `export const auth={}; export const functions={}; export const httpsCallable=(_, name)=>async data=>({data:await window.call(name,data)});` }));
        } }],
    });
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 360, height: 780 }, timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
        page.setDefaultTimeout(4000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', dialog => dialog.accept());
        await page.context().route('**/*', route => route.request().url().startsWith('https://offline.test/')
            ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' }) : route.abort());
        const shift = (time, availableSpots = 5) => ({ id: time, time, availableSpots, bookingOpen: true, duration: 60 });
        let paid = false, cancelled = false, submitted, whatsappPhone;
        const date = '2027-03-03';
        const calls = [];
        await page.exposeFunction('call', (name, data) => {
            calls.push(name);
            switch (name) {
                case 'getPublicClassSchedule': return { whatsappPhone, days: [
                    { date: '2027-03-01', classes: [shift('6:30'), shift('11:59'), shift('12:00')] },
                    { date: '2027-03-02', classes: [shift('07:00', 0)] },
                    { date, classes: [shift('6:30'), shift('10:00'), shift('12:00')] },
                ] };
                case 'getPublicClassSession': return { bookingOpen: true, seats: [{ status: 'available', spotNumber: 5 }] };
                case 'createClassPaymentQuote': return { amount: 8, paymentCollector: { name: 'Titular Prueba', yapePhone: '+51900000000' } };
                case 'lookupPersonalTrainingMember': return data.dni === '12345678' ? { matched: true, name: 'Ana Prueba', phone: '900000001' } : { matched: false };
                case 'createPublicClassReservation':
                    submitted = data;
                    return { bookingId: 'test', accessToken: 'token', spotNumber: 5, verifierToken: 'mock', whatsappPhone: '+51900000000', notification: { date, time: '6:30', memberName: data.name, spotNumber: 5, amount: 8 } };
                case 'getPublicClassReservation': return { bookingId: 'test', spotNumber: 5, date, time: '6:30', status: paid ? 'confirmed' : 'pending', paymentStatus: paid ? 'paid' : 'pending' };
                case 'cancelPublicClassReservation': cancelled = data.accessToken === 'token'; return { status: 'cancelled' };
                case 'getClassPaymentSettings': return { configured: false };
                default: throw new Error('Unexpected call: ' + name);
            }
        });
        const open = async (route = '/') => {
            await page.goto('https://offline.test' + route);
            await page.evaluate(() => {
                Date.now = () => Date.parse('2027-03-01T17:15:00Z');
                Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
            });
            await page.addStyleTag({ content: css });
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
        };
        const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const button = name => page.getByRole('button', { name });
        await open();
        assert.match(await page.locator('nav [aria-pressed=true]').innerText(), /03.*\s+2 horarios/);
        assert.equal(await button(/12:00/).count(), 0);
        await fits();
        await page.locator('nav button').first().click();
        const chat = page.getByRole('link', { name: 'Consultar por WhatsApp' });
        const destination = async () => (await chat.getAttribute('href')).split('?')[0];
        assert.equal(await destination(), 'https://wa.me/51951296572');
        for (const [phone, expected] of [['+51907935299', '51951296572'], ['+51900000001', '51900000001']]) {
            whatsappPhone = phone;
            await open();
            await page.locator('nav button').first().click();
            assert.equal(await destination(), `https://wa.me/${expected}`);
        }
        await page.locator('nav button').last().click();
        assert.equal(await page.locator('header button').count(), 1);
        await button('Actualizar horarios').waitFor();
        await page.getByText('MEGAGYM', { exact: true }).waitFor();
        await button(/6:30/).click();
        await button('Volver a horarios').click();
        await button(/6:30/).click();
        await button('Copiar número de Yape').click();
        await page.getByText('Número copiado').waitFor();
        assert.equal(await page.evaluate(() => window.copied), '900000000');
        await fits();
        await page.getByLabel('DNI').fill('12345678');
        await page.getByLabel('WhatsApp').fill('900000001');
        await page.getByText(/Datos completados/).waitFor();
        assert.equal(await page.getByLabel('Nombre completo').inputValue(), 'Ana Prueba');
        await button('Reservar para otra persona').click();
        assert.equal(await page.getByLabel('Nombre completo').inputValue(), '');
        await page.getByLabel('DNI').fill('00000001');
        await page.getByLabel('WhatsApp').fill('900000002');
        await page.getByLabel('Nombre completo').fill('Cliente Externo');
        await button('Otro objetivo').click();
        await page.getByLabel(/Autorizo/).check();
        await button('Enviar pago y reservar').click();
        assert.equal(submitted, undefined);
        await page.getByLabel(/Código de operación/).fill('012345');
        await button('Enviar pago y reservar').click();
        await page.getByText('¡Solicitud recibida!').waitFor();
        assert.equal(await button('Volver al inicio').count(), 0);
        await button('Cancelar y liberar mi cupo').waitFor();
        await button('Ver más horarios').click();
        await button('Actualizar horarios').waitFor();
        assert.equal(submitted.date, date);
        assert.equal(submitted.paymentMethod, 'Yape');
        await open();
        await page.getByText('Tu próxima reserva').waitFor();
        await button('Avisar mi pago por WhatsApp').waitFor();
        await fits();
        await button(/6:30/).click();
        assert.equal(await page.getByLabel('DNI').inputValue(), '00000001');
        assert.equal(await page.getByLabel('WhatsApp').inputValue(), '900000002');
        assert.equal(await page.getByLabel('Nombre completo').inputValue(), 'Cliente Externo');
        assert.equal(await button('Otro objetivo').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.getByLabel(/Código de operación/).inputValue(), '');
        paid = true;
        await open();
        await page.getByText('Confirmada', { exact: true }).waitFor();
        assert.equal(await button('Avisar mi pago por WhatsApp').count(), 0);
        await button('Cancelar y liberar mi cupo').click();
        await page.getByText('Tu próxima reserva').waitFor({ state: 'detached' });
        assert.equal(cancelled, true);
        assert.equal(await page.evaluate(() => localStorage.getItem('personal-training-reservation:test')), null);
        await open('/panel');
        await button('Configurar Yape ahora').click();
        await page.getByRole('dialog').waitFor();
        await fits();
        assert.deepEqual(errors, []);
        console.log('OK: mobile schedule, payment, member, external, saved booking, confirmation, cancellation and Yape panel. Mock calls:', calls.length);
    } finally { await browser.close(); }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
