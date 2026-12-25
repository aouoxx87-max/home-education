from fastapi import Request


def same_origin(request: Request) -> bool:
    """校验同源信息，GET 允许省略 Origin。"""
    headers = request.headers
    expected = f"{request.scope['scheme']}://{headers['host']}"
    origins = headers.getlist("origin")
    return (
        (origins == [expected] or (request.method == "GET" and not origins))
        and all(site == "same-origin" for site in headers.getlist("sec-fetch-site"))
        and all(ref.startswith(expected + "/") for ref in headers.getlist("referer"))
    )
