import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import {
  HOVER_ACTIONS,
  SIDEBAR_LIMITS,
  computeGeometry,
  type DensityPreset,
  type SelectionStyle,
  type SidebarSettings,
  type SidebarSortMode,
  type WorktreeBadgeMode,
} from "../../shared/sidebar-settings";
import { palette, selectionColors, type Palette } from "../look";
import { extText } from "./ext-strings";
import { useSidebarSettingsValues } from "./use-sidebar-prefs";

function Stepper({
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onChange,
  p,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  onChange(next: number): void;
  p: Palette;
}) {
  const decDisabled = disabled || value <= min;
  const incDisabled = disabled || value >= max;
  const btnStyle = (off: boolean, pressed: boolean) => ({
    width: 28,
    height: 28,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: p.guide,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    opacity: off ? 0.4 : 1,
    backgroundColor: !off && pressed ? p.pressed : p.hover,
  });
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Decrease"
        disabled={decDisabled}
        onPress={() => onChange(Math.max(min, value - step))}
        style={({ pressed }) => btnStyle(decDisabled, pressed)}
      >
        <Icon name="Minus" size={13} color={p.foreground} />
      </Pressable>
      <Text
        style={{
          minWidth: 44,
          textAlign: "center",
          color: p.foreground,
          fontSize: 13,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}{unit ?? ""}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Increase"
        disabled={incDisabled}
        onPress={() => onChange(Math.min(max, value + step))}
        style={({ pressed }) => btnStyle(incDisabled, pressed)}
      >
        <Icon name="Plus" size={13} color={p.foreground} />
      </Pressable>
    </View>
  );
}

function LivePreview({ settings, p }: { settings: SidebarSettings; p: Palette }) {
  const { t } = useTranslation(extText);
  const g = computeGeometry(settings);
  const sel = selectionColors(p, settings.selectionStyle);
  const rows: readonly { label: string; depth: number; active?: boolean; badge?: boolean; count?: number }[] = [
    { label: t("previewParent"), depth: 0, count: 2 },
    { label: t("previewActive"), depth: 1, active: true, badge: true },
    { label: t("previewDeep"), depth: 2 },
  ];
  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: p.guide,
        backgroundColor: p.background,
        padding: 10,
      }}
    >
      <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600", marginBottom: 6 }}>
        {t("previewHeading")}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 8, minHeight: g.rowMinHeight, marginBottom: g.projectGapBelow }}>
        <Icon name="ChevronDown" size={14} color={p.muted} />
        <Text numberOfLines={1} style={{ color: p.muted, fontSize: g.titleFontSize, fontWeight: "600" }}>
          {t("previewProject")}
        </Text>
      </View>
      {rows.map((row) => {
        const left = g.slotX(row.depth);
        const guideX = g.connectorX(row.depth) - 0.5;
        return (
          <View
            key={row.label}
            style={{
              minHeight: g.rowMinHeight,
              paddingVertical: g.rowPaddingY,
              paddingLeft: left,
              paddingRight: 10,
              marginBottom: g.rowGap,
              borderRadius: 7,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              borderWidth: row.active && sel.borderColor !== "transparent" ? 1 : 0,
              borderColor: row.active ? sel.borderColor : "transparent",
              backgroundColor: row.active ? sel.backgroundColor : "transparent",
            }}
          >
            {row.active && sel.barColor ? (
              <View
                style={{
                  position: "absolute",
                  left: 2,
                  top: 5,
                  bottom: 5,
                  width: 3,
                  borderRadius: 2,
                  backgroundColor: sel.barColor,
                }}
              />
            ) : null}
            <View
              style={{
                position: "absolute",
                left: guideX,
                top: -2,
                bottom: -2,
                width: 1,
                backgroundColor: p.guide,
              }}
            />
            <Icon name="Bot" size={14} color={row.active ? p.foreground : p.muted} />
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                color: p.foreground,
                fontSize: g.titleFontSize,
                lineHeight: g.titleLine,
                fontWeight: row.active && settings.boldActiveTitle ? "600" : "400",
                opacity: row.active ? 1 : 0.78,
              }}
            >
              {row.label}
            </Text>
            {row.badge && settings.worktreeBadgeMode !== "hidden" ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Icon name="FolderGit2" size={12} color={p.worktrees[0]} />
                {settings.worktreeBadgeMode === "full" ? (
                  <Text style={{ color: p.worktrees[0], fontSize: 11 }}>feat/ui</Text>
                ) : null}
              </View>
            ) : null}
            {row.count ? (
              <View
                style={{
                  paddingHorizontal: 5,
                  height: 18,
                  borderRadius: 9,
                  backgroundColor: p.hover,
                  borderWidth: 1,
                  borderColor: p.guide,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: p.muted, fontSize: 10, fontWeight: "600" }}>{row.count}</Text>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export function SidebarSettingsScreen(props: PluginSurfaceProps) {
  const p = palette(props.theme.colors);
  const { t } = useTranslation(extText);
  const { settings, saving, ready, patch, reset } = useSidebarSettingsValues();
  const disabled = !ready || saving;

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: 16, gap: 16, maxWidth: 720, width: "100%", alignSelf: "center" }}
    >
      <LivePreview settings={settings} p={p} />

      <SettingsSection title={t("settingsSectionLayout")}>
        <SettingsCard>
          <SettingsSelect<DensityPreset>
            label={t("densityPreset")}
            hint={t("densityPresetHint")}
            value={settings.densityPreset}
            disabled={disabled}
            options={[
              { value: "compact", label: t("densityCompact") },
              { value: "standard", label: t("densityStandard") },
              { value: "relaxed", label: t("densityRelaxed") },
              { value: "custom", label: t("densityCustom") },
            ]}
            onValueChange={(value) => { void patch("densityPreset", value); }}
          />
          <SettingsRow label={t("indentStep")} hint={t("indentStepHint")}>
            <Stepper
              value={settings.indentStep}
              {...SIDEBAR_LIMITS.indentStep}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("indentStep", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("maxIndentDepth")} hint={t("maxIndentDepthHint")}>
            <Stepper
              value={settings.maxIndentDepth}
              {...SIDEBAR_LIMITS.maxIndentDepth}
              disabled={disabled}
              onChange={(v) => { void patch("maxIndentDepth", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("rowMinHeight")} hint={t("rowMinHeightHint")}>
            <Stepper
              value={settings.rowMinHeight}
              {...SIDEBAR_LIMITS.rowMinHeight}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("rowMinHeight", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("rowPaddingY")} hint={t("rowPaddingYHint")}>
            <Stepper
              value={settings.rowPaddingY}
              {...SIDEBAR_LIMITS.rowPaddingY}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("rowPaddingY", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("rowGap")} hint={t("rowGapHint")}>
            <Stepper
              value={settings.rowGap}
              {...SIDEBAR_LIMITS.rowGap}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("rowGap", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("projectGapBelow")} hint={t("projectGapBelowHint")}>
            <Stepper
              value={settings.projectGapBelow}
              {...SIDEBAR_LIMITS.projectGapBelow}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("projectGapBelow", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("projectBlockGap")} hint={t("projectBlockGapHint")}>
            <Stepper
              value={settings.projectBlockGap}
              {...SIDEBAR_LIMITS.projectBlockGap}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("projectBlockGap", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsRow label={t("titleFontSize")} hint={t("titleFontSizeHint")}>
            <Stepper
              value={settings.titleFontSize}
              {...SIDEBAR_LIMITS.titleFontSize}
              unit="px"
              disabled={disabled}
              onChange={(v) => { void patch("titleFontSize", v); }}
              p={p}
            />
          </SettingsRow>
          <SettingsSelect<WorktreeBadgeMode>
            label={t("worktreeBadgeMode")}
            hint={t("worktreeBadgeModeHint")}
            value={settings.worktreeBadgeMode}
            disabled={disabled}
            options={[
              { value: "full", label: t("worktreeFull") },
              { value: "icon", label: t("worktreeIcon") },
              { value: "hidden", label: t("worktreeHidden") },
            ]}
            onValueChange={(value) => { void patch("worktreeBadgeMode", value); }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionHighlight")}>
        <SettingsCard>
          <SettingsSelect<SelectionStyle>
            label={t("selectionStyle")}
            hint={t("selectionStyleHint")}
            value={settings.selectionStyle}
            disabled={disabled}
            options={[
              { value: "accent-bar", label: t("selectionAccentBar") },
              { value: "accent-fill", label: t("selectionAccentFill") },
              { value: "neutral", label: t("selectionNeutral") },
            ]}
            onValueChange={(value) => { void patch("selectionStyle", value); }}
          />
          <SettingsSwitch
            label={t("boldActiveTitle")}
            hint={t("boldActiveTitleHint")}
            value={settings.boldActiveTitle}
            disabled={disabled}
            onValueChange={(v) => { void patch("boldActiveTitle", v); }}
          />
          <SettingsSwitch
            label={t("keepActiveVisible")}
            hint={t("keepActiveVisibleHint")}
            value={settings.keepActiveVisibleWhenCollapsed}
            disabled={disabled}
            onValueChange={(v) => { void patch("keepActiveVisibleWhenCollapsed", v); }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionBehavior")}>
        <SettingsCard>
          <SettingsSelect<SidebarSortMode>
            label={t("sortMode")}
            hint={t("sortModeHint")}
            value={settings.sortMode}
            disabled={disabled}
            options={[
              { value: "last_prompt", label: t("sortLastPrompt") },
              { value: "last_activity", label: t("sortLastActivity") },
              { value: "manual", label: t("sortManual") },
            ]}
            onValueChange={(value) => { void patch("sortMode", value); }}
          />
          <SettingsSwitch
            label={t("defaultCollapseSubagents")}
            hint={t("defaultCollapseSubagentsHint")}
            value={settings.defaultCollapseSubagents}
            disabled={disabled}
            onValueChange={(v) => { void patch("defaultCollapseSubagents", v); }}
          />
          <SettingsSwitch
            label={t("showHostHeaders")}
            hint={t("showHostHeadersHint")}
            value={settings.showHostHeaders}
            disabled={disabled}
            onValueChange={(v) => { void patch("showHostHeaders", v); }}
          />
          <SettingsSwitch
            label={t("showPinnedSection")}
            hint={t("showPinnedSectionHint")}
            value={settings.showPinnedSection}
            disabled={disabled}
            onValueChange={(v) => { void patch("showPinnedSection", v); }}
          />
          <SettingsSwitch
            label={t("pinnedLeaveProject")}
            hint={t("pinnedLeaveProjectHint")}
            value={settings.pinnedLeaveProject}
            disabled={disabled || !settings.showPinnedSection}
            onValueChange={(v) => { void patch("pinnedLeaveProject", v); }}
          />
          <SettingsSwitch
            label={t("showRunningItems")}
            hint={t("showRunningItemsHint")}
            value={settings.showRunningItems}
            disabled={disabled}
            onValueChange={(v) => { void patch("showRunningItems", v); }}
          />
          <SettingsRow label={t("maxRunningRows")} hint={t("maxRunningRowsHint")}>
            <Stepper
              value={settings.maxRunningRows}
              {...SIDEBAR_LIMITS.maxRunningRows}
              disabled={disabled || !settings.showRunningItems}
              onChange={(v) => { void patch("maxRunningRows", v); }}
              p={p}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionHoverActions")}>
        <SettingsCard>
          {HOVER_ACTIONS.map((id) => (
            <SettingsSwitch
              key={id}
              label={t(HOVER_ACTION_LABEL[id])}
              hint={id === "level-pin" ? t("hoverPinHint") : undefined}
              value={settings.hoverActions.includes(id)}
              disabled={disabled}
              onValueChange={(on) => {
                const next = HOVER_ACTIONS.filter((a) => (a === id ? on : settings.hoverActions.includes(a)));
                void patch("hoverActions", next);
              }}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionReset")}>
        <SettingsCard>
          <SettingsAction
            label={t("resetDefaults")}
            hint={t("resetDefaultsHint")}
            actionLabel={t("resetAction")}
            disabled={disabled}
            onPress={() => { void reset(); }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}

const HOVER_ACTION_LABEL = {
  "level-pin": "hoverPin",
  panes: "hoverPanes",
  rename: "hoverRename",
  "ai-retitle": "hoverAiRetitle",
  "copy-ref": "hoverCopyRef",
  "copy-path": "hoverCopyPath",
  archive: "hoverArchive",
} as const;
