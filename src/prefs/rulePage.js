import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {
    RULE_AXES,
    buildRuleState,
    parseRuleState,
} from '../lib/rules.js';
import {isDecoratableKind} from '../lib/detector.js';
import {
    axisName,
    axisAutomaticState,
    axisUnavailableReason,
    keyAxisCapabilities,
    asMarkup,
} from '../lib/rulePresenter.js';
import {readEntries, setAllRuleEntries} from '../lib/settings.js';
import {
    populateAxisIcons,
    buildAxisSwitch,
    resolveRuleDisplay,
    setupRuleRowHeader,
} from './ruleUi.js';
import {setupWindowPickerAction} from './windowPicker.js';

// Rebuilt on every change: the row list is the smallest thing that can stay honest.
function prepareDisplayRows(entries, installedApps) {
    const rows = [];
    for (const [key, entry] of Object.entries(entries ?? {})) {
        if (!entry || !entry.state)
            continue;

        const {appInfo, name: appName} = resolveRuleDisplay(key, installedApps);

        rows.push({
            key,
            state: entry.state,
            title: entry.title || '',
            appName,
            appInfo,
        });
    }

    rows.sort((a, b) => {
        const nameCmp = a.appName.localeCompare(b.appName);
        return nameCmp !== 0 ? nameCmp : a.key.localeCompare(b.key);
    });

    return rows;
}

function buildDeleteRuleButton(onClick) {
    const deleteTooltip = _('Revert to the automatic decision');
    const deleteButton = new Gtk.Button({
        icon_name: 'user-trash-symbolic',
        css_classes: ['flat', 'destructive-action'],
        valign: Gtk.Align.CENTER,
        margin_start: 12,
        tooltip_text: deleteTooltip,
    });
    deleteButton.update_property([Gtk.AccessibleProperty.LABEL], [deleteTooltip]);
    deleteButton.connect('clicked', onClick);
    return deleteButton;
}

function buildUnavailableAxisRow(axis, {decoratable, properties}) {
    const unavailableRow = new Adw.ActionRow({
        title: asMarkup(axisName(axis)),
        sensitive: false,
    });
    const reason = axisUnavailableReason(axis, {decoratable, properties});
    const reasonLabel = new Gtk.Label({
        label: reason,
        css_classes: ['dim-label'],
        valign: Gtk.Align.CENTER,
        halign: Gtk.Align.FILL,
        hexpand: true,
        xalign: 1.0,
        wrap: false,
        ellipsize: Pango.EllipsizeMode.END,
        tooltip_text: reason,
    });
    unavailableRow.add_suffix(reasonLabel);
    return unavailableRow;
}

function buildRuleRow(rowData, ctx, onRefresh) {
    const {settings, installedApps, iconTheme} = ctx;
    const {key: ruleKey, state, title: sample, appName, appInfo: cachedAppInfo} = rowData;
    const {properties, appInfo: resolvedAppInfo, name: resolvedName} = resolveRuleDisplay(ruleKey, installedApps);
    const appInfo = cachedAppInfo ?? resolvedAppInfo;
    const name = appName || resolvedName;
    const corrected = parseRuleState(state) ?? new Set();
    const caps = keyAxisCapabilities(properties);
    const decoratable = isDecoratableKind(properties);

    const row = new Adw.ExpanderRow();
    setupRuleRowHeader(row, {
        name,
        sampleTitle: sample,
        properties,
        appInfo,
    });
    const removeRuleAndRefresh = () => {
        const entries = readEntries(settings);
        delete entries[ruleKey];
        setAllRuleEntries(settings, entries);
        onRefresh();
    };

    const deleteButton = buildDeleteRuleButton(removeRuleAndRefresh);
    const iconBox = new Gtk.Box({spacing: 8, valign: Gtk.Align.CENTER});
    populateAxisIcons(iconBox, corrected, caps, iconTheme);

    // ExpanderRow prepends suffixes to keep its arrow last, so add in reverse visual order.
    row.add_suffix(deleteButton);
    row.add_suffix(iconBox);

    const onAxisChange = (axis, isCorrected) => {
        const entries = readEntries(settings);
        const currentEntry = entries[ruleKey];
        if (!currentEntry)
            return;

        const currentAxes = parseRuleState(currentEntry.state) ?? new Set();
        const nextAxes = new Set(currentAxes);
        if (isCorrected)
            nextAxes.add(axis);
        else
            nextAxes.delete(axis);
        const nextStateStr = buildRuleState(nextAxes);

        if (!nextStateStr) {
            removeRuleAndRefresh();
            return;
        }

        currentEntry.state = nextStateStr;
        setAllRuleEntries(settings, entries);
        populateAxisIcons(iconBox, nextAxes, caps, iconTheme);
    };

    for (const axis of RULE_AXES) {
        if (!caps[axis]) {
            row.add_row(buildUnavailableAxisRow(axis, {decoratable, properties}));
            continue;
        }
        row.add_row(buildAxisSwitch(axis, corrected, onAxisChange,
            axisAutomaticState(axis, properties)));
    }

    return row;
}

export function setupCorrectionsGroup(page, ctx) {
    const {settings, installedApps, isWindowAlive} = ctx;

    const pickButton = new Gtk.Button({
        child: new Adw.ButtonContent({
            icon_name: 'list-add-symbolic',
            label: _('Pick window…'),
        }),
        css_classes: ['flat'],
        tooltip_text: _('The correction applies to every window of its kind'),
        valign: Gtk.Align.CENTER,
    });

    const rulesGroup = new Adw.PreferencesGroup({
        title: asMarkup(_('Corrections')),
        description: asMarkup(_('Corrections apply per window kind; a switch corrects the automatic decision for one axis')),
        header_suffix: pickButton,
    });
    page.add(rulesGroup);

    const rows = [];

    let renderScheduled = false;
    let pendingFocusKey = null;
    const scheduleRenderRules = ({focusKey = null} = {}) => {
        if (focusKey)
            pendingFocusKey = focusKey;
        if (renderScheduled)
            return;
        renderScheduled = true;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            renderScheduled = false;
            if (isWindowAlive())
                renderRules();
            return GLib.SOURCE_REMOVE;
        });
    };

    const renderRules = () => {
        for (const row of rows)
            rulesGroup.remove(row);
        rows.length = 0;

        const entries = readEntries(settings);
        const displayRows = prepareDisplayRows(entries, installedApps);

        if (displayRows.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: asMarkup(_('Use “Pick window…” to correct a window that is decorated incorrectly')),
                sensitive: false,
            });
            rulesGroup.add(emptyRow);
            rows.push(emptyRow);
            return;
        }

        let focusedRow = null;
        for (const rowData of displayRows) {
            const row = buildRuleRow(rowData, ctx, () => scheduleRenderRules());
            rulesGroup.add(row);
            rows.push(row);
            if (pendingFocusKey && rowData.key === pendingFocusKey) {
                focusedRow = row;
                row.set_expanded(true);
            }
        }
        pendingFocusKey = null;

        if (focusedRow && isWindowAlive())
            focusedRow.grab_focus();
    };

    setupWindowPickerAction(pickButton, ctx, ruleKey => scheduleRenderRules({focusKey: ruleKey}));

    renderRules();
}
