const PROVIDER_ALIASES = {
  netflix: ["netflix"],
  "prime-video": ["amazon prime video", "prime video"],
  "disney-plus": ["disney plus"],
  max: ["max", "hbo max"],
  globoplay: ["globoplay"],
  "paramount-plus": ["paramount plus"],
  "apple-tv-plus": ["apple tv plus"],
  crunchyroll: ["crunchyroll"],
  youcine: [],
};

function normalizeProviderLabel(value) {
  return String(value || "")
    .replace(/\+/g, " plus ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}

function providerMatches(provider, providerNames = []) {
  const aliases = PROVIDER_ALIASES[provider];
  if (!aliases?.length) return false;
  return providerNames.some((value) => {
    const normalized = normalizeProviderLabel(
      typeof value === "string" ? value : value?.provider_name,
    );
    return aliases.some((alias) => normalized.includes(alias));
  });
}

function buildProgressIdentity({
  provider,
  providerContentId,
  title,
  seasonNumber,
  episodeNumber,
} = {}) {
  const normalizedProvider = String(provider || "").trim().toLowerCase();
  const contentIdentity = String(
    providerContentId || String(title || "").trim().toLowerCase(),
  );
  const season = Number(seasonNumber);
  const episode = Number(episodeNumber);
  const episodeSuffix =
    Number.isInteger(season) && season > 0 && Number.isInteger(episode) && episode > 0
      ? `:s${season}:e${episode}`
      : "";
  return `${normalizedProvider}:${contentIdentity}${episodeSuffix}`;
}

function sameEpisode(left = {}, right = {}) {
  const leftSeason = Number(left.seasonNumber) || null;
  const leftEpisode = Number(left.episodeNumber) || null;
  const rightSeason = Number(right.seasonNumber) || null;
  const rightEpisode = Number(right.episodeNumber) || null;
  if (!leftSeason || !leftEpisode || !rightSeason || !rightEpisode) return true;
  return leftSeason === rightSeason && leftEpisode === rightEpisode;
}

module.exports = {
  PROVIDER_ALIASES,
  buildProgressIdentity,
  normalizeProviderLabel,
  providerMatches,
  sameEpisode,
};
