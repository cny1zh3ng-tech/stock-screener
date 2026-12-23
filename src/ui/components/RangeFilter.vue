<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RangeCond, RangeField } from '../../core/screener'
import { FIELD_META } from '../../core/metrics'
import { clamp, fmt, rangeText, scaleFor, nudge, snapValue, unitOf, type End } from '../hitting/model'
import InfoTip from './InfoTip.vue'

const props=defineProps<{field:RangeField;modelValue:RangeCond;favorite:boolean;cover:number;total:number;open?:boolean;disabledReason:string}>()
const emit=defineEmits<{change:[field:RangeField,v:RangeCond];pin:[field:RangeField];finance:[]}>()
const expanded=ref(!!props.open)
const scale=computed(()=>scaleFor(props.field))
const meta=computed(()=>FIELD_META[props.field])
const unit=computed(()=>unitOf(props.field))
const name=computed(()=>({roe:'净资产收益率 ROE',peTtm:'市盈率 PE'} as Record<string,string>)[props.field]||meta.value.label)
const active=computed(()=>props.modelValue.lo!==null||props.modelValue.hi!==null)
const ends:End[]=['lo','hi']
const label=(e:End)=>e==='lo'?'下限':'上限'
const inputs:Partial<Record<End,HTMLInputElement>>={}
const balls:Partial<Record<End,HTMLElement>>={}
const track=ref<HTMLElement>()
const error=ref('')
const focus=ref<End|null>(null)
const draft=ref<Record<End,string>>({lo:'',hi:''})
const flash=ref<End|null>(null)
const getText=(e:End)=>props.modelValue[e]===null?'':fmt(props.modelValue[e]!)
watch(()=>[props.modelValue.lo,props.modelValue.hi],()=>{
  for(const e of ends)if(focus.value!==e)draft.value[e]=getText(e)
  error.value=''
},{immediate:true})
function commit(e:End,n:number|null){
  const {lo,hi}=props.modelValue
  if(n!=null && (!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER/meta.value.scale))error.value='请输入有效数字'
  else if(n!=null && ((e==='lo'&&hi!=null&&n>hi)||(e==='hi'&&lo!=null&&n<lo)))error.value='下限不能大于上限'
  else{
    error.value=''
    if (!focus.value) draft.value[e]=n===null?'':fmt(n)
    emit('change',props.field,{...props.modelValue,[e]:n})
    return
  }
  draft.value[e]=getText(e)
}
function finish(e:End){
  focus.value=null
  const raw=draft.value[e].trim().replace(/[,，]/g,'').replace(/％|%/g,'').replace('−','-')
  commit(e,raw===''?null:/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)?Number(raw):NaN)
}
function clear(){
  error.value=''
  emit('change',props.field,{lo:null,hi:null})
}
function toggleSign(){
  const e=focus.value
  if(e)draft.value[e]=draft.value[e].startsWith('-')?draft.value[e].slice(1):'-'+draft.value[e]
}
function hit(e:End,ev:MouseEvent){
  const n=nudge(props.field,props.modelValue,e)
  if(n===null){inputs[e]?.focus();return}
  if(n===props.modelValue[e])return
  commit(e,n)
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const bat=(ev.currentTarget as HTMLElement).querySelector('svg')
  bat?.animate([{transform:'rotate(0)'},{transform:'rotate(16deg) translateY(1px)',offset:.32},{transform:'rotate(-2deg)',offset:.76},{transform:'rotate(0)'}],{duration:180})
  const sign=e==='lo'?1:-1
  balls[e]?.animate([{transform:'rotate(0deg)'},{transform:'rotate('+sign*21+'deg) translateX('+sign+'px)'},{transform:'rotate(0deg)'}],{duration:180})
}
function pos(e:End){
  const s=scale.value!
  const n=props.modelValue[e]
  return n===null?(e==='lo'?0:1):clamp((n-s.start)/(s.end-s.start))
}
let drag:{x:number;y:number;id:number;side:End|null;moving:boolean;thumb:boolean}|null=null
const part=(ev:PointerEvent)=>{
  const rect=track.value!.getBoundingClientRect()
  return clamp((ev.clientX-rect.left)/rect.width)
}
function down(ev:PointerEvent){
  if(!ev.isPrimary||ev.button!==0)return
  const x=part(ev)
  const a=Math.abs(x-pos('lo')), b=Math.abs(x-pos('hi'))
  drag={x:ev.clientX,y:ev.clientY,id:ev.pointerId,side:Math.abs(a-b)<.001?null:a<b?'lo':'hi',moving:false,thumb:Math.min(a,b)*track.value!.clientWidth<15}
  track.value!.setPointerCapture(ev.pointerId)
}
function move(ev:PointerEvent,ending=false){
  if(!drag||ev.pointerId!==drag.id)return
  const dx=ev.clientX-drag.x,dy=ev.clientY-drag.y
  if(!drag.moving){
    if(Math.abs(dy)>Math.abs(dx)&&Math.abs(dy)>4){cancel();return}
    if(Math.abs(dx)<4&&(!ending||drag.thumb))return
    drag.moving=true
    drag.side??=dx<0?'lo':'hi'
  }
  const e=drag.side!
  flash.value=e
  const v=snapValue(scale.value!,part(ev))
  const n=e==='lo'?Math.min(v,props.modelValue.hi??Infinity):Math.max(v,props.modelValue.lo??-Infinity)
  if(n!==props.modelValue[e])commit(e,n)
}
function cancel(){drag=null;flash.value=null}
function key(e:End,ev:KeyboardEvent){
  if(ev.key==='Delete'||ev.key==='Backspace'){ev.preventDefault();commit(e,null);return}
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(ev.key))return
  ev.preventDefault()
  const s=scale.value!, v=props.modelValue[e]
  const d=ev.key==='ArrowLeft'||ev.key==='ArrowDown'?-1:1
  commit(e,v===null?(e==='lo'?s.start:s.end):Number(fmt(v+d*s.step)))
}
</script>
<template>
  <section class="rf" :data-field="field" :class="{chosen:active}">
    <div class="rf-header">
      <button type="button" class="rf-title" :aria-expanded="expanded" @click="expanded=!expanded">
        <span>{{ name }}</span>
        <small v-if="!expanded" class="num">{{ disabledReason ? '暂无数据' : rangeText(modelValue,unit) }}</small>
      </button>
      <InfoTip :title="name" :formula="meta.formula" :source="meta.source" :frequency="meta.frequency"/>
      <button type="button" class="pin" role="switch" :aria-label="name+' 设为常用'" :aria-checked="favorite" @click="emit('pin',field)"><span>常用</span></button>
    </div>
    <div v-if="expanded" class="inside">
      <div v-if="disabledReason" class="unavailable">
        {{ disabledReason }}
        <button v-if="field!=='chg60d' && !['peTtm','totalMv','volumeRatio','turnover','changePct'].includes(field)" @click="emit('finance')">更新财务</button>
        <button v-if="active" @click="clear">移除条件</button>
      </div>
      <template v-else>
        <div class="limits">
          <template v-for="e in ends" :key="e">
            <input :ref="el=>inputs[e]=el as HTMLInputElement" v-model="draft[e]" class="bound num" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
              :aria-label="name+label(e)+'，'+unit" :placeholder="focus===e?label(e):'∞'" @focus="focus=e" @blur="finish(e)" @keydown.enter="inputs[e]?.blur()" />
            <button type="button" :class="['bat',e]" :aria-label="name+(e==='lo'?'提高下限':'降低上限')" @click="hit(e,$event)"><svg viewBox="0 0 44 44" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><g transform="rotate(42 22 22)" stroke="#121f33" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round">
<path d="M16.7 3.7Q16.7 .6 22 .6Q27.3 .6 27.3 3.7L26.6 17.2Q26 21 24.5 25L23.7 38.4H20.3L19.5 25Q18 21 17.4 17.2Z" fill="#edbc82"/>
<path d="M24.5 2.9L23.8 15Q23.7 19 22.3 24" fill="none" stroke="#bb7c49" stroke-width="1.3"/><path d="M19.4 4L20 15.8" fill="none" stroke="#fff0ce" stroke-width="1.45"/>
<path d="M19.7 27.5H24.3L24 39H20Z" fill="#972c35"/><path d="M20.8 32.3L23.2 31M20.9 35.6L23.1 34.5" stroke="#fff4dc" stroke-width="1.25"/>
<rect x="18.6" y="38.8" width="6.8" height="3.9" rx="1.55" fill="#edbc82"/></g></svg></button>
          </template>
          <span class="measure">{{ unit }}</span>
        </div>
        <div v-if="scale" class="slider">
          <div ref="track" class="rail" :class="{dragging:flash}" @pointerdown="down" @pointermove="move($event)" @pointerup="move($event,true);cancel()" @pointercancel="cancel" @lostpointercapture="cancel">
            <div class="base"></div>
            <div class="fill" :style="{left:pos('lo')*100+'%', right:(1-pos('hi'))*100+'%'}"></div>
            <i v-for="j in scale.count" :key="j" :style="{left:(j-1)*100/(scale.count-1)+'%'}"></i>
            <button v-for="e in ends" :key="e" class="ball" type="button" role="slider" :aria-label="name+label(e)"
              :aria-valuemin="Math.min(scale.start,modelValue[e]??scale.start)" :aria-valuemax="Math.max(scale.end,modelValue[e]??scale.end)"
              :aria-valuenow="modelValue[e]??(e==='lo'?scale.start:scale.end)" :aria-valuetext="modelValue[e]===null?'不限':getText(e)+unit"
              :style="{left:pos(e)*100+'%',zIndex:flash===e?3:1}" @keydown="key(e,$event)">
              <img :ref="el=>balls[e]=el as HTMLElement" src="/favicon.svg" alt="" draggable="false" />
            </button>
          </div>
          <div class="ticks num"><span>{{ scale.start }}</span><span>{{ scale.end }}</span></div>
        </div>
        <div class="meta">
          <span v-if="error" role="alert">{{ error }}</span>
          <button v-else-if="focus" type="button" @pointerdown.prevent="toggleSign">± 正负切换</button>
          <span v-else>覆盖 {{ cover.toLocaleString() }} · 缺失 {{ (total-cover).toLocaleString() }}</span>
          <button v-if="active" type="button" @click="clear">清除</button>
          <span v-else-if="scale">轻击 {{ scale.step }}{{ unit }}</span>
        </div>
      </template>
    </div>
  </section>
</template>
<style scoped>
.rf{border-bottom:1px solid var(--border-subtle);padding:3px 0}
.rf-header,.rf-title,.meta,.unavailable{display:flex;align-items:center;gap:6px}
.rf-header{min-height:46px;gap:2px}
@media(max-width:365px){.rf-header .rf-title{font-size:14px}.rf-header :deep(.tip){width:29px}}
.rf-title{flex:1;font-size:15px;font-weight:600;justify-content:space-between;text-align:left;min-width:0;min-height:44px;line-height:1.35}
.rf-header :deep(.tip){width:36px;justify-content:center;flex-shrink:0}
.rf-title small{flex-shrink:0;max-width:48%;font-weight:500;color:var(--text-tertiary);font-size:13px;text-align:right;overflow-wrap:anywhere}
.chosen .rf-title small,.chosen .rf-title span{color:var(--accent)}
.pin{min-height:44px;flex-shrink:0;touch-action:manipulation}
.pin span{background:var(--bg-sunken);border-radius:20px;color:var(--text-secondary);display:flex;gap:4px;width:60px;height:28px;padding:3px;align-items:center;font-size:11px;font-weight:600}
.pin span:before{flex-shrink:0;content:"";width:22px;height:22px;background:#fff;box-shadow:0 1px 4px #17121825;border-radius:50%}
.pin[aria-checked=true] span{background:#852c36;flex-direction:row-reverse;color:#fff}
.limits{display:grid;grid-template-columns:minmax(0,1fr) 44px 42px 44px minmax(0,1fr);align-items:center}
.bound{min-width:0;width:100%;background:var(--bg-sunken);height:42px;padding:0 3px;text-align:center;border:1px solid transparent;border-radius:11px;color:var(--text-primary);font-size:17px;font-weight:600}
.bound:focus{border-color:var(--accent);outline:0}
.bound::placeholder{color:var(--text-secondary);font-weight:500}
.bound:last-of-type{grid-column:5;grid-row:1}
.bat{height:44px;display:grid;place-items:center;touch-action:manipulation;grid-row:1}
.bat svg{width:35px;height:35px;transform-origin:17% 85%;overflow:visible}
.bat.lo{grid-column:2}.bat.hi{grid-column:4;transform:scaleX(-1)}
.measure{grid-row:1;grid-column:3;text-align:center;font-size:13px;color:var(--text-secondary)}
.slider{padding:0 18px;margin-top:4px;user-select:none;-webkit-user-select:none}
.rail{height:44px;position:relative;touch-action:pan-y;cursor:pointer}
.rail:before{content:'';position:absolute;inset:0 -16px}
.base,.fill,.rail i{position:absolute;top:calc(50% - 2px);border-radius:6px;height:4px;pointer-events:none}
.base{background:var(--border-strong);width:100%}.fill{background:var(--accent)}
.rail i{width:4px;height:9px;top:calc(50% - 4.5px);margin-left:-2px;background:var(--text-secondary)}
.ball{width:44px;height:44px;display:grid;place-items:center;position:absolute;top:0;margin-left:-22px;touch-action:pan-y}
.ball img{border-radius:50%;height:25px;width:25px;box-shadow:0 1px 4px #0003;pointer-events:none}
.ticks,.meta,.unavailable{font-size:12px;color:var(--text-secondary);display:flex;justify-content:space-between}
.ticks{margin:-7px -6px 0;line-height:1.2}
.meta{min-height:30px;padding-bottom:3px;color:var(--text-secondary)}
.meta button,.unavailable button,.meta [role=alert]{font-size:13px;color:var(--accent);font-weight:600;min-height:34px;min-width:44px}
.unavailable{line-height:1.5;padding:4px 0 10px;flex-wrap:wrap}
@media(prefers-reduced-motion:no-preference){.rail:not(.dragging) .ball,.rail:not(.dragging) .fill{transition:left .13s ease-out,right .13s ease-out}}
</style>
