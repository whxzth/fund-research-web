"""Small optional-dependency fallbacks used by the web integration.

The upstream crawler lists tqdm and fake-useragent as conveniences. The actual
HTTP engine remains aiohttp-based; these fallbacks keep the crawler usable when
only the required HTTP dependency is available.
"""


class _Progress:
    def __init__(self, total=0, **_kwargs):
        self.total = total
        self.n = 0
        self.description = ""

    def set_description(self, value):
        self.description = value

    def update(self, value=1):
        self.n += value

    def close(self):
        return None


class _Tqdm:
    tqdm = _Progress


tqdm = _Tqdm()


class UserAgent:
    @property
    def random(self):
        return "FundCrawler/2.0 (research-only; +https://fund.eastmoney.com/)"
