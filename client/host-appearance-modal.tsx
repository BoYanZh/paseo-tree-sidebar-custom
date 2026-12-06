import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_HOST_COLOR,
  DEFAULT_HOST_ICON,
  HOST_COLORS,
  HOST_ICONS,
  HOST_ICON_LUCIDE,
  hostColorForeground,
  hostColorSwatch,
  type HostColor,
  type HostIcon,
  type ResolvedHostAppearance,
} from "../shared/host-appearance";
import type { Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

export function HostAppearanceModal({
  open,
  hostLabel,
  appearance,
  themeAppearance,
  p,
  onChange,
  onClose,
}: {
  open: boolean;
  hostLabel: string;
  appearance: ResolvedHostAppearance;
  themeAppearance: "light" | "dark";
  p: Palette;
  onChange(next: Partial<ResolvedHostAppearance>): void;
  onClose(): void;
}) {
  const { t } = useTranslation(sidebarText);
  const activeGlyphColor = hostColorForeground(appearance.color, themeAppearance) ?? p.foreground;
  const isDefault = appearance.icon === DEFAULT_HOST_ICON && appearance.color === DEFAULT_HOST_COLOR;

  return (
    <Modal
      open={open}
      title={t("hostAppearanceTitle", { host: hostLabel })}
      icon={<Icon name={HOST_ICON_LUCIDE[appearance.icon]} size={18} color={activeGlyphColor} />}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Modal.Content>
        <View style={{ gap: 16 }}>
          <View style={{ gap: 8 }}>
            <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("hostIconLabel")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {HOST_ICONS.map((icon: HostIcon) => {
                const selected = appearance.icon === icon;
                return (
                  <Pressable
                    key={icon}
                    accessibilityRole="button"
                    accessibilityLabel={icon}
                    accessibilityState={{ selected }}
                    onPress={() => onChange({ icon })}
                    style={({ pressed }) => ({
                      width: 40,
                      height: 40,
                      borderRadius: 8,
                      alignItems: "center",
                      justifyContent: "center",
                      borderWidth: 1,
                      borderColor: selected ? p.accent : p.guide,
                      backgroundColor: selected ? p.accentTint : pressed ? p.pressed : "transparent",
                    })}
                  >
                    <Icon
                      name={HOST_ICON_LUCIDE[icon]}
                      size={18}
                      color={selected ? activeGlyphColor : p.muted}
                    />
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={{ gap: 8 }}>
            <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("hostColorLabel")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {HOST_COLORS.map((color: HostColor) => {
                const selected = appearance.color === color;
                const swatch = hostColorSwatch(color);
                return (
                  <Pressable
                    key={color}
                    accessibilityRole="button"
                    accessibilityLabel={color === "none" ? t("hostColorDefault") : color}
                    accessibilityState={{ selected }}
                    onPress={() => onChange({ color })}
                    style={({ pressed }) => ({
                      width: 32,
                      height: 32,
                      borderRadius: 16,
                      alignItems: "center",
                      justifyContent: "center",
                      borderWidth: selected ? 2 : 1,
                      borderColor: selected ? p.foreground : p.guide,
                      backgroundColor: pressed ? p.pressed : "transparent",
                    })}
                  >
                    {swatch ? (
                      <View
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 11,
                          backgroundColor: swatch,
                        }}
                      />
                    ) : (
                      <Icon name="Ban" size={14} color={p.muted} />
                    )}
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
            {!isDefault ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("resetOrder")}
                onPress={() => onChange({ icon: DEFAULT_HOST_ICON, color: DEFAULT_HOST_COLOR })}
                style={({ pressed }) => ({
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderRadius: 6,
                  backgroundColor: pressed ? p.pressed : "transparent",
                })}
              >
                <Text style={{ color: p.muted, fontSize: 13 }}>{t("resetOrder")}</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("done")}
              onPress={onClose}
              style={({ pressed }) => ({
                paddingHorizontal: 14,
                paddingVertical: 6,
                borderRadius: 6,
                backgroundColor: p.foreground,
                opacity: pressed ? 0.85 : 1,
              })}
            >
              <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>{t("done")}</Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
