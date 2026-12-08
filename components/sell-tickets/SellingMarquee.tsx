import styles from './selling.module.css'

const MESSAGE = (
    <span className="flex items-center gap-3 px-6">
        you keep 100% of your ticket price <span className="w-1 h-1 rounded-full bg-hexred" /> get paid as you sell with stripe connect{' '}
        <span className="w-1 h-1 rounded-full bg-hexred" /> no monthly fee <span className="w-1 h-1 rounded-full bg-hexred" />
    </span>
)

export default function SellingMarquee() {
    return (
        <div className="bg-white border-y border-gray-200 py-4 overflow-hidden relative z-20">
            <div className={`${styles.marqueeTrack} font-mono text-xs uppercase tracking-widest text-gray-400`}>
                {MESSAGE}
                {MESSAGE}
                {MESSAGE}
            </div>
        </div>
    )
}
