import '@logseq/libs';

import { appKindName, type AppBridge } from '../bridge/bridge.ts';
import { DEFAULT_PORT } from '../bridge/appClient.ts';
import { t } from '../core/i18n.ts';
import { looksLikeTransferLink } from '../core/transfer.ts';
import { presetDisplayName, PROVIDER_PRESETS, presetDefaultRegion, type DestinationConfig, type StorageCredentials } from '../core/types.ts';
import { addFromTransfer, checkDestination, manualDestination, saveManual, transferErrorMessage, type ManualFields } from '../setup.ts';
import type { DestinationStore } from '../store/destinations.ts';
import type { Uploads } from '../uploads.ts';
import { field, h, value } from './dom.ts';

type View = 'home' | 'transfer' | 'manual' | 'app' | 'pick';

export interface PanelDeps {
  store: DestinationStore;
  bridge: AppBridge;
  uploads: Uploads;
  failedCount(): Promise<number>;
  retryFailed(): Promise<void>;
  /** Requests go through Logseq's proxy, so the Aktar app can be reached. */
  canReachApp: boolean;
}

const EMPTY_MANUAL: ManualFields = { preset: 'cloudflareR2', accountID: '', endpoint: '', region: 'auto', bucket: '', publicBaseURL: '', accessKeyId: '', secretAccessKey: '' };

/**
 * The plugin's own window: destinations, the Aktar app connection, and
 * failed uploads. It's the plugin frame itself, shown over Logseq.
 */
export class Panel {
  private readonly deps: PanelDeps;
  private readonly root: HTMLElement;
  private view: View = 'home';
  private message: { text: string; kind: 'info' | 'error' } | null = null;
  private manual: ManualFields = { ...EMPTY_MANUAL };
  private manualErrors: Partial<Record<keyof ManualFields, string>> = {};
  /** A checked destination whose public link didn't open, waiting for "Save anyway". */
  private pendingManual: { destination: DestinationConfig; credentials: StorageCredentials } | null = null;
  private busy = false;
  private pickResolve: ((files: File[]) => void) | null = null;

  constructor(deps: PanelDeps, root: HTMLElement) {
    this.deps = deps;
    this.root = root;
    deps.store.onChange(() => this.visible && this.render());
    deps.bridge.onChange(() => this.visible && this.render());
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.visible) this.close();
    });
  }

  private get visible(): boolean {
    return logseq.isMainUIVisible;
  }

  open(view: View = 'home', message: string | null = null): void {
    this.view = view;
    this.message = message ? { text: message, kind: 'info' } : null;
    logseq.showMainUI({ autoFocus: true });
    this.render();
    if (this.deps.bridge.configured) void this.deps.bridge.refresh();
  }

  close(): void {
    if (this.pickResolve) {
      this.pickResolve([]);
      this.pickResolve = null;
    }
    logseq.hideMainUI({ restoreEditingCursor: true });
  }

  /** Files chosen with a button in this window, for when Logseq's own window can't open a picker. */
  pickFiles(): Promise<File[]> {
    return new Promise((resolve) => {
      this.pickResolve = resolve;
      this.open('pick');
    });
  }

  private go(view: View): void {
    this.view = view;
    this.message = null;
    this.render();
  }

  private say(text: string, kind: 'info' | 'error' = 'info'): void {
    this.message = { text, kind };
    this.render();
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.render();
    try {
      await action();
    } finally {
      this.busy = false;
      this.render();
    }
  }

  render(): void {
    const body = (() => {
      switch (this.view) {
        case 'home':
          return this.home();
        case 'transfer':
          return this.transferForm();
        case 'manual':
          return this.manualForm();
        case 'app':
          return this.appForm();
        case 'pick':
          return this.pickForm();
      }
    })();
    const card = h(
      'div',
      { class: 'card', role: 'dialog', 'aria-label': 'Aktar' },
      h(
        'header',
        {},
        this.view === 'home' ? null : h('button', { class: 'link', onclick: () => this.go('home') }, t('Back')),
        h('h1', {}, 'Aktar'),
        h('button', { class: 'icon', 'aria-label': t('Close'), onclick: () => this.close() }, '×'),
      ),
      this.message ? h('p', { class: `message ${this.message.kind}` }, this.message.text) : null,
      body,
    );
    const overlay = h('div', {
      class: 'overlay',
      onclick: (event: Event) => {
        if (event.target === overlay) this.close();
      },
    }, card);
    this.root.replaceChildren(overlay);
  }

  // MARK: Home

  private home(): HTMLElement {
    const { store, bridge } = this.deps;
    const destinations = store.all();
    const current = store.defaultDestination();
    const rows = destinations.map((d) => {
      const kindName = appKindName(d.appKind, d.appProvider);
      const viaApp = kindName ? t('{0}, through the Aktar app', kindName) : t('through the Aktar app');
      const status = d.fromApp && !store.hasKeys(d.id) ? viaApp : store.hasKeys(d.id) ? presetDisplayName(d.preset) : t('keys missing on this computer');
      return h(
        'li',
        {},
        h(
          'label',
          { class: 'destination' },
          h('input', {
            type: 'radio',
            name: 'default',
            checked: d.id === current?.id,
            onchange: () => void store.setDefault(d.id),
          }),
          h('span', { class: 'name' }, d.name),
          h('span', { class: 'hint' }, d.publicBaseURL ? `${status} · ${d.publicBaseURL}` : status),
        ),
        d.fromApp && !store.hasKeys(d.id)
          ? null
          : h('button', {
              class: 'link danger',
              onclick: () =>
                void this.run(async () => {
                  await store.remove(d.id);
                  this.say(t('“{0}” is removed from this computer.', d.name));
                }),
            }, t('Remove')),
      );
    });
    const failed = h('p', { class: 'hint' });
    void this.deps.failedCount().then((count) => {
      if (count === 0) return;
      failed.replaceChildren(
        count === 1 ? t('1 upload failed and is kept on this computer.') : t('{0} uploads failed and are kept on this computer.', count),
        ' ',
        h('button', { class: 'link', onclick: () => void this.run(() => this.deps.retryFailed()) }, t('Retry')),
      );
    });
    return h(
      'div',
      {},
      h('h2', {}, t('Uploads go to')),
      destinations.length
        ? h('ul', { class: 'destinations' }, rows)
        : h('p', { class: 'hint' }, t('No destination yet. Add one from the Aktar app with a transfer link, enter one by hand, or connect the Aktar app on this computer.')),
      h(
        'div',
        { class: 'actions' },
        h('button', { onclick: () => this.go('transfer') }, t('Add from transfer link')),
        h('button', { onclick: () => this.go('manual') }, t('Add manually')),
        h('button', { onclick: () => this.go('app') }, t('Aktar app')),
      ),
      h('p', { class: 'hint' }, t('Aktar app: {0}', bridge.describe())),
      failed,
    );
  }

  // MARK: Transfer

  private transferForm(): HTMLElement {
    const link = h('textarea', { name: 'link', rows: '3', placeholder: 'aktar://import#…', spellcheck: 'false' });
    void navigator.clipboard
      ?.readText()
      .then((text) => {
        if (!link.value && looksLikeTransferLink(text.trim())) link.value = text.trim();
      })
      .catch(() => undefined);
    const form = h(
      'form',
      {
        onsubmit: (event: Event) => {
          event.preventDefault();
          void this.run(async () => {
            try {
              const destination = await addFromTransfer(this.deps.store, value(form, 'link'), value(form, 'code'));
              this.view = 'home';
              this.say(t('“{0}” is added, and uploads go there now.', destination.name));
            } catch (error) {
              this.say(transferErrorMessage(error), 'error');
            }
          });
        },
      },
      h('p', { class: 'hint' }, t('In Aktar on your Mac, PC or phone, open the destination, choose Share and copy the transfer link.')),
      field(t('Transfer link'), link),
      field(t('Code'), h('input', { name: 'code', placeholder: 'XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false' }), t('Type the 12-character code shown next to the link.')),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary', disabled: this.busy }, this.busy ? t('Adding…') : t('Add'))),
    );
    return form;
  }

  // MARK: Manual

  private manualForm(): HTMLElement {
    const m = this.manual;
    const e = this.manualErrors;
    const input = (name: keyof ManualFields, extra: Record<string, string> = {}) =>
      h('input', { name, value: m[name], autocomplete: 'off', spellcheck: 'false', ...extra, oninput: (event: Event) => (m[name] = (event.target as HTMLInputElement).value) });
    const preset = h(
      'select',
      {
        name: 'preset',
        onchange: (event: Event) => {
          m.preset = (event.target as HTMLSelectElement).value;
          if (PROVIDER_PRESETS.includes(m.preset as never)) m.region = presetDefaultRegion(m.preset as never);
          if (m.preset === 'amazonS3' && !m.endpoint) m.endpoint = 'https://s3.us-east-1.amazonaws.com';
          this.render();
        },
      },
      PROVIDER_PRESETS.map((p) => h('option', { value: p, selected: p === m.preset }, presetDisplayName(p))),
    );
    const r2 = m.preset === 'cloudflareR2';
    const save = async (destination: DestinationConfig, credentials: StorageCredentials) => {
      await saveManual(this.deps.store, destination, credentials);
      this.manual = { ...EMPTY_MANUAL };
      this.pendingManual = null;
      this.view = 'home';
      this.say(t('“{0}” is added, and uploads go there now.', destination.name));
    };
    const form = h(
      'form',
      {
        onsubmit: (event: Event) => {
          event.preventDefault();
          void this.run(async () => {
            const built = manualDestination(m);
            if ('errors' in built) {
              this.manualErrors = built.errors;
              this.message = { text: t('Check the fields marked below.'), kind: 'error' };
              return;
            }
            this.manualErrors = {};
            this.message = { text: t('Checking the bucket…'), kind: 'info' };
            this.render();
            const check = await checkDestination(() => this.deps.uploads.test(built.destination, built.credentials));
            if (check.kind === 'ok') return save(built.destination, built.credentials);
            if (check.kind === 'publicUnreachable') this.pendingManual = built;
            this.message = { text: check.message, kind: 'error' };
          });
        },
      },
      field(t('Storage provider'), preset),
      r2 ? field(t('Cloudflare account ID'), input('accountID'), undefined, e.accountID) : field(t('Endpoint URL'), input('endpoint', { placeholder: 'https://' }), undefined, e.endpoint),
      r2 ? null : field(t('Region'), input('region'), undefined, e.region),
      field(t('Bucket'), input('bucket'), undefined, e.bucket),
      field(t('Public URL the links start with'), input('publicBaseURL', { placeholder: 'https://files.example.com' }), undefined, e.publicBaseURL),
      field(t('Access Key ID'), input('accessKeyId'), undefined, e.accessKeyId),
      field(t('Secret Access Key'), input('secretAccessKey', { type: 'password' }), t('Kept in the plugin’s storage on this computer, not in Logseq’s settings or your graph.'), e.secretAccessKey),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'submit', class: 'primary', disabled: this.busy }, this.busy ? t('Checking…') : t('Test and save')),
        this.pendingManual
          ? h('button', {
              type: 'button',
              onclick: () => {
                const pending = this.pendingManual;
                if (pending) void this.run(() => save(pending.destination, pending.credentials));
              },
            }, t('Save anyway'))
          : null,
      ),
    );
    return form;
  }

  // MARK: App

  private appForm(): HTMLElement {
    const { bridge } = this.deps;
    if (!this.deps.canReachApp) {
      return h('p', { class: 'hint' }, t('Connecting to the Aktar app needs Logseq 2.0 or later on desktop. Add the destination with a transfer link instead.'));
    }
    const form = h(
      'form',
      {
        onsubmit: (event: Event) => {
          event.preventDefault();
          void this.run(async () => {
            const token = value(form, 'token').trim();
            const port = Number(value(form, 'port')) || DEFAULT_PORT;
            if (!/^(?:[0-9a-f]{32,128}|akt_[A-Za-z0-9_-]{43})$/i.test(token)) {
              this.say(t('That isn’t an Aktar token. Copy it from Aktar’s Settings > Integrations.'), 'error');
              return;
            }
            const state = await bridge.save(token, port);
            if (state.kind === 'connected') {
              this.view = 'home';
              const count = state.destinations.length;
              this.say(count === 1 ? t('Connected to Aktar {0}. 1 destination is ready.', state.version) : t('Connected to Aktar {0}. {1} destinations are ready.', state.version, count));
            } else {
              this.say(t('Couldn’t connect to Aktar: {0}', bridge.describe()), 'error');
            }
          });
        },
      },
      h('p', { class: 'hint' }, t('With Aktar for Mac or Windows running, uploads can go through it: Logseq never sees the keys, and uploads show up in Aktar’s history.')),
      h('p', {}, t('Status: {0}', bridge.describe())),
      field(t('Token'), h('input', { name: 'token', type: 'password', autocomplete: 'off', spellcheck: 'false' }), t('In Aktar, open Settings > Integrations and copy the token.')),
      field(t('Port'), h('input', { name: 'port', type: 'number', value: String(bridge.currentPort), min: '1', max: '65535' })),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'submit', class: 'primary', disabled: this.busy }, t('Connect')),
        bridge.configured
          ? h('button', {
              type: 'button',
              onclick: () =>
                void this.run(async () => {
                  await bridge.disconnect();
                  this.say(t('Disconnected from the Aktar app.'));
                }),
            }, t('Disconnect'))
          : null,
      ),
    );
    return form;
  }

  // MARK: Pick

  private pickForm(): HTMLElement {
    const input = h('input', {
      type: 'file',
      multiple: true,
      onchange: () => {
        const files = Array.from(input.files ?? []);
        const resolve = this.pickResolve;
        this.pickResolve = null;
        logseq.hideMainUI({ restoreEditingCursor: true });
        resolve?.(files);
      },
    });
    return h('div', {}, h('p', {}, t('Choose the files to upload.')), input);
  }
}
