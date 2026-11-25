// Game identity. Change GAME_SUFFIX to rename the game (the "迅迅xxx" part).
export const GAME_PREFIX = '迅迅';
export const GAME_SUFFIX = '枪手'; // ← 换成你自己的名字，例如 “迅迅突击” 就把这里改成 突击
export const GAME_NAME = GAME_PREFIX + GAME_SUFFIX;
export const GAME_TAGLINE = '正面防线 · 舒适视角';

// 'wire' = 3D low-poly wireframe enemies (default, crisp on the green display),
// 'flat' = simple 2D icons.
export const RENDER_STYLE = 'wire';
// true = draw the AI-generated enemy sprites instead of the wireframes.
// Medal artwork is used either way.
export const ENEMY_SPRITES = false;

// TTS callouts stay off: the game is played without voice, and speech can
// steal audio focus on the glasses.
export const VOICE_CALLOUTS = false;
