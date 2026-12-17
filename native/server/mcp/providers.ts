import { z } from 'zod';
import { forecast, forecastRequest, findings, links } from '../../shared/room-apps';
import { parseVideoURL } from '../../shared/video-reference';
import { searchWeb } from '../agents/web-search';

const placeSchema = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        admin1: z.string().optional(),
        country: z.string().optional(),
        latitude: z.number(),
        longitude: z.number(),
      }),
    )
    .optional(),
});
const numbers = z.array(z.number().nullable());
const dailySchema = z.object({
  daily: z.object({
    time: z.array(z.string()),
    temperature_2m_min: numbers,
    temperature_2m_max: numbers,
    weather_code: numbers,
    precipitation_probability_max: numbers,
    wind_speed_10m_max: numbers,
    wind_direction_10m_dominant: numbers,
  }),
});
function sky(code: number | null) {
  if (code == null) return 'Unavailable';
  if (code <= 3) return ['Clear', 'Mostly clear', 'Partly cloudy', 'Overcast'][code];
  if (code < 50) return 'Fog';
  if (code < 60) return 'Drizzle';
  if (code < 70) return 'Rain';
  if (code < 80 || code === 85 || code === 86) return 'Snow';
  if (code < 90) return 'Showers';
  return 'Thunderstorms';
}

export async function getForecast(raw: unknown, signal: AbortSignal, request = fetch) {
  const input = forecastRequest.parse(raw);
  const stop = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  async function read(endpoint: string, query: Record<string, string>) {
    const res = await request(endpoint + '?' + new URLSearchParams(query), {
      signal: stop,
      redirect: 'error',
    });
    if (!res.ok) throw Error('Open-Meteo could not retrieve this forecast. Try again.');
    return res.json();
  }
  const result = placeSchema.parse(
    await read('https://geocoding-api.open-meteo.com/v1/search', {
      name: input.location.split(',')[0].trim(),
      count: '10',
      language: 'en',
    }),
  );
  const region = input.location.split(',')[1]?.trim().toLowerCase();
  const place = result.results?.find(
    (item) => !region || [item.admin1, item.country].some((s) => s?.toLowerCase().includes(region)),
  );
  if (!place) throw Error('No matching place. Try a city followed by a full region or country name.');
  const { daily } = dailySchema.parse(
    await read('https://api.open-meteo.com/v1/forecast', {
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      timezone: 'auto',
      forecast_days: String(input.days),
      temperature_unit: input.unit,
      wind_speed_unit: input.unit === 'fahrenheit' ? 'mph' : 'kmh',
      daily:
        'temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,wind_speed_10m_max,wind_direction_10m_dominant',
    }),
  );
  const periods = daily.time.flatMap((day, i) => {
    const lo = daily.temperature_2m_min[i],
      hi = daily.temperature_2m_max[i],
      angle = daily.wind_direction_10m_dominant[i];
    if (lo == null || hi == null) return [];
    return [
      {
        day,
        lo,
        hi,
        sky: sky(daily.weather_code[i]),
        chance: daily.precipitation_probability_max[i] ?? null,
        wind: daily.wind_speed_10m_max[i] ?? null,
        direction:
          angle == null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(angle / 45) % 8],
      },
    ];
  });
  if (!periods.length) throw Error('No forecast data was available.');
  return forecast.parse({
    ...input,
    place: [place.name, place.admin1, place.country].filter(Boolean).join(', '),
    periods,
    at: Date.now(),
  });
}

export async function runRoomAction(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  search = searchWeb,
) {
  if (name === 'get_forecast') return getForecast(args, signal);
  if (name === 'embed_video' && !parseVideoURL(args.url))
    throw Error('Use a valid YouTube watch or share link.');
  if (name === 'search_sources' || name === 'search_videos') {
    const video = name === 'search_videos';
    const query = String(args.query);
    const result = await search(query, video, signal);
    const sources = (video ? (result.candidates ?? []) : result.sources)
      .flatMap((source) => {
        const checked = links.element.safeParse(source);
        return checked.success ? [checked.data] : [];
      })
      .slice(0, 6);
    return findings.parse({ query, answer: result.answer.slice(0, 3600), sources, at: Date.now() });
  }
  return args;
}
