<!-- The fan-content notice Bully Pulpit Games asks for, under the pages people see first. -->
<script lang="ts">
  import { t } from '../lib/text';
</script>

<footer class="credits">
  <p>
    {t('Backfire is an unofficial, fan-made tool for Fiasco by Bully Pulpit Games, who are in no way affiliated with it.')}
    {t('For more information, see')} <a href="https://bullypulpitgames.com/games/fiasco/license/" target="_blank" rel="noopener">bullypulpitgames.com/games/fiasco/license</a>.
  </p>
  <p>{t('FIASCO™ and the FIASCO™ logo are trademarks of Bully Pulpit Games LLC. All rights reserved.')}</p>
</footer>

<style>
  .credits { max-width: 1180px; margin: 0 auto; padding: 0 32px 32px; font-size: 13px; line-height: 1.5; color: var(--muted); }
  .credits p { margin: 0; }
  .credits a { color: var(--cyan); }
  @media (max-width: 640px) { .credits { padding: 0 16px 24px; } }
</style>
