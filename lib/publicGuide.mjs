import { resolveChampionLocalizedName } from "./championLocalization.mjs";
import { buildPublicIconPath } from "./championIcons.mjs";
import { assembleGuideDetail } from "./guides.mjs";

export function publicChampion(row, lang = "ru_ru") {
  return {
    slug: row.slug,
    name: resolveChampionLocalizedName({
      slug: row.slug, lang, nameLocalizations: row.nameLocalizations || {}, fallbackName: row.name,
    }),
    icon: row.icon,
    roles: Array.isArray(row.roles) ? row.roles : [],
  };
}

export function guideIndexItem(row, lang) {
  const { slug, name, icon, roles } = publicChampion(row, lang);
  return {
    slug, name, iconUrl: icon ? buildPublicIconPath(slug, icon) : null, roles,
    title: null, patch: null, recommendedRole: null, tier: null,
    availableLanes: [], buildCount: 0, updatedAt: null,
  };
}

export function officialGuideDetail(row, officialMeta, abilities, lang) {
  const champion = publicChampion(row, lang);
  return assembleGuideDetail({
    summary: { ...champion, title: officialMeta?.championTitle || null },
    officialMeta, abilities, buildBreakdown: null,
    variants: [], sections: [], skillOrders: [], skillRows: [], matchups: [], entities: [],
  });
}
