import { sendChartToSimulator, useChartInSimulator } from '../chart-library.js';
import { checkOnlineImport } from '../online-import.js';
import { phiNotice } from '../dialog.js';

export const embedded = window.parent !== window;
if (new URLSearchParams(location.search).get('embed')) document.documentElement.classList.add('phi-embed');

export async function deliverOfficialChart({ song, difficulty, downloadOnly, build, save, status }) {
  // The catalog has a stable song ID, but no immutable package revision. The export worker
  // generates its own random chart ID, and version.txt labels the catalog, not these bytes.
  const source = { provider: 'official', id: JSON.stringify([song.id, difficulty]), name: song.name, level: difficulty };
  try {
    if (!downloadOnly) {
      status('正在检查本地谱面库…');
      const decision = await checkOnlineImport(source);
      if (decision.action === 'cancel') {
        status('已取消导入。');
        return;
      }
      if (decision.action === 'local') {
        status('正在使用本地副本…');
        await useChartInSimulator(decision.key, decision.path, embedded);
        status('已使用本地副本。');
        return;
      }
    }
    status('正在下载谱面文件…');
    const { blob, fileName } = await build();
    if (downloadOnly) {
      save(blob, fileName);
      status(`已下载 ${fileName}`);
      return;
    }
    status('正在导入到模拟器…');
    const result = await sendChartToSimulator(blob, fileName, embedded, [source]);
    status(result?.cancelled ? '已取消导入。' : !embedded ? '正在跳转到模拟器…'
      : result.reused ? '已使用本地副本。' : `已导入 ${fileName}`);
  } catch (error) {
    const title = downloadOnly ? '下载失败' : '导入失败';
    status(title);
    void phiNotice(title, error.message || String(error));
  }
}
