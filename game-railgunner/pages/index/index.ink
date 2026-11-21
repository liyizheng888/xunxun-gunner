<script def>
{
  "navigationBarTitleText": "迅迅枪手",
  "description": "正面防线：小幅转头瞄准自动开火，轻拍镜腿释放脉冲。",
  "disableScroll": true
}
</script>

<script setup>
import { createRailGunner } from '../../lib/page.js';
export default createRailGunner();
</script>

<page>
  <view class="page">
    <canvas id="scene" width="480" height="352" class="scene" bindtap="onCanvasTap"></canvas>
    <text ink:if="{{error}}" class="error">{{error}}</text>
  </view>
</page>

<style>
.page {
  width: 100%;
  height: 100%;
  background-color: #000000;
  position: relative;
  overflow: hidden;
}
.scene {
  width: 480px;
  height: 352px;
}
.error {
  position: absolute;
  left: 24px;
  top: 90px;
  width: 432px;
  color: #40ff5e;
  font-size: 16px;
}
</style>
