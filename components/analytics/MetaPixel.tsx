'use client'

import Script from 'next/script'
import { useAnalyticsConsent } from './consent'

// HX-54: the Meta Pixel (and its cookies) load only after the visitor presses Accept on the
// cookie banner, the same rule Google Analytics already follows. Decline, or no answer yet,
// means no request to Meta at all.
export function MetaPixelInit({ pixelId }: { pixelId: string }) {
    const consented = useAnalyticsConsent()
    if (!pixelId || !consented) return null

    return (
        <Script id="meta-pixel-init" strategy="afterInteractive">{`
            !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
            n.callMethod.apply(n,arguments):n.queue.push(arguments)};
            if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
            n.queue=[];t=b.createElement(e);t.async=!0;
            t.src=v;s=b.getElementsByTagName(e)[0];
            s.parentNode.insertBefore(t,s)}(window,document,'script',
            'https://connect.facebook.net/en_US/fbevents.js');
            fbq('init',${JSON.stringify(pixelId)});
            fbq('track','PageView');
            (function(){var q=window.__hxFbqQueue||[];window.__hxFbqQueue=[];
            for(var i=0;i<q.length;i++){try{fbq.apply(null,q[i])}catch(e){}}})();
        `}</Script>
    )
}
