/* 班级管理平台 Service Worker（最小可用）
 * 策略：
 *   · 预缓存应用外壳：/pet-garden/ 与 /pet-garden/favicon.svg
 *   · 导航请求 network-first（拿到新 HTML 就用新的），断网回退缓存
 *   · 静态资源 stale-while-revalidate（先给缓存，后台更新）
 *   · 绝不缓存 /pet-garden/api/（数据必须实时，且带鉴权头不能落缓存）
 * 兼容：Chromium 60-80 —— 只用 ES2017 以内语法（无 ?. / replaceAll / Array.at）。
 */
var CACHE_NAME = 'pet-garden-v1'
var BASE = '/pet-garden/'
var PRECACHE_URLS = [BASE, BASE + 'favicon.svg']

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(PRECACHE_URLS)
    }).then(function () {
      return self.skipWaiting()
    })
  )
})

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE_NAME) return caches.delete(key)
        return null
      }))
    }).then(function () {
      return self.clients.claim()
    })
  )
})

function isApiRequest(url) {
  return url.pathname.indexOf(BASE + 'api/') === 0 || url.pathname.indexOf('/api/') === 0
}

// 导航请求：network-first，失败/超时回退缓存里的应用外壳
function networkFirstNavigation(event) {
  return fetch(event.request).then(function (response) {
    if (response && response.ok) {
      var copy = response.clone()
      caches.open(CACHE_NAME).then(function (cache) {
        cache.put(BASE, copy)
      })
    }
    return response
  }).catch(function () {
    return caches.match(BASE).then(function (cached) {
      return cached || caches.match(event.request)
    })
  })
}

// 静态资源：stale-while-revalidate
function staleWhileRevalidate(event) {
  return caches.match(event.request).then(function (cached) {
    var network = fetch(event.request).then(function (response) {
      if (response && response.ok) {
        var copy = response.clone()
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(event.request, copy)
        })
      }
      return response
    }).catch(function () {
      return cached
    })
    return cached || network
  })
}

self.addEventListener('fetch', function (event) {
  var request = event.request
  if (request.method !== 'GET') return

  var url
  try {
    url = new URL(request.url)
  } catch (e) {
    return
  }
  // 跨域资源不接管
  if (url.origin !== self.location.origin) return
  // 接口不缓存、不拦截（鉴权/实时数据）
  if (isApiRequest(url)) return

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(event))
    return
  }

  // 只缓存静态资源；其它请求原样走网络
  if (url.pathname.indexOf(BASE) === 0 || url.pathname === '/favicon.svg') {
    event.respondWith(staleWhileRevalidate(event))
  }
})
